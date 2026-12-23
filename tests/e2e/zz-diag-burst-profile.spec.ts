import { copyFileSync, cpSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { captainTurn, renderWake } from "../../src/core/orchestrator/wakes";
import type { FreezeLine } from "../../src/core/freeze/freezeRecorder";
import { appPathsFor } from "../../src/core/paths";
import type { ScriptedCall } from "../helpers/scriptedCalls";
import { readFreezes } from "../helpers/freezeRecord";
import { scratchDir } from "../helpers/scratchDirs";
import { seedCaptainSizedRecord } from "./captainSizedRecord";
import { waitForFirstmateIdle } from "./crew";
import { builtAppDir, launchApp, SHORT_TICK } from "./launch";
import { mockSpawnGoal, REACT_PROMPT_MARKER, SPAWN_PROMPT_MARKER } from "./mockProvider";
import { promptInput } from "./prompt";
import { served } from "./providerRequest";
import { reportLine, startedLine, taskKey, taskKeys } from "./rails";
import { typeInto } from "./windowKeys";

// Diagnostic only (a tmp branch): where the freeze journey's nine-start
// burst spends its busiest main-thread turns on the captain-sized record, and
// every process start inside each.

type ProfileNode = {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number };
  children?: number[];
};
type Profile = {
  nodes: ProfileNode[];
  startTime: number;
  endTime: number;
  samples: number[];
  timeDeltas: number[];
};

const short = (url: string) => url.replace(/^.*\//, "");
const frameName = (node: ProfileNode) =>
  `${node.callFrame.functionName || "(anon)"} ${short(node.callFrame.url)}:${node.callFrame.lineNumber + 1}`;

function indexProfile(profile: Profile) {
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
  const parent = new Map<number, number>();
  for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id);
  const times: number[] = [];
  let at = profile.startTime;
  for (const delta of profile.timeDeltas) {
    at += delta;
    times.push(at);
  }
  const stackOf = (id: number) => {
    const out: ProfileNode[] = [];
    let current: number | undefined = id;
    while (current !== undefined) {
      const node = nodes.get(current);
      if (!node) break;
      out.push(node);
      current = parent.get(current);
    }
    return out;
  };
  return { times, stackOf };
}

/** Self, inclusive and entry times (ms) of the samples between two monotonic stamps (µs). */
function summarize(profile: Profile, fromUs: number, toUs: number, label: string): string[] {
  const { times, stackOf } = indexProfile(profile);
  const self = new Map<string, number>();
  const inclusive = new Map<string, number>();
  const entries: { name: string; ms: number }[] = [];
  let total = 0;
  for (let index = 0; index < profile.samples.length; index += 1) {
    const at = times[index] as number;
    if (at < fromUs || at > toUs) continue;
    const next = times[index + 1] ?? at;
    const ms = (next - at) / 1000;
    total += ms;
    const stack = stackOf(profile.samples[index] as number);
    const inner = stack[0];
    if (!inner) continue;
    self.set(frameName(inner), (self.get(frameName(inner)) ?? 0) + ms);
    const seen = new Set<string>();
    for (const node of stack.slice(0, -1)) {
      const name = frameName(node);
      if (seen.has(name)) continue;
      seen.add(name);
      inclusive.set(name, (inclusive.get(name) ?? 0) + ms);
    }
    const entryNode = stack.length >= 2 ? stack[stack.length - 2] : inner;
    const entry = entryNode ? frameName(entryNode) : "?";
    const last = entries.at(-1);
    if (last && last.name === entry) last.ms += ms;
    else entries.push({ name: entry, ms });
  }
  const top = (map: Map<string, number>, count: number) =>
    [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, count)
      .map(([name, ms]) => `${ms.toFixed(1)} ${name}`)
      .join(" | ");
  return [
    `[diag] ${label}: ${total.toFixed(1)} ms sampled`,
    `[diag]   self: ${top(self, 14)}`,
    `[diag]   inclusive: ${top(inclusive, 28)}`,
    `[diag]   entries: ${entries
      .filter((entry) => entry.ms >= 2)
      .map((entry) => `${entry.ms.toFixed(1)} ${entry.name}`)
      .join(" > ")}`,
  ];
}

/** Busy spans: samples not idle nor program, merged across gaps of at most `gapUs`. */
function busySpans(profile: Profile, gapUs: number) {
  const { times, stackOf } = indexProfile(profile);
  const spans: { from: number; to: number }[] = [];
  for (let index = 0; index < profile.samples.length; index += 1) {
    const stack = stackOf(profile.samples[index] as number);
    const name = stack[0]?.callFrame.functionName;
    if (name === "(idle)" || name === "(program)" || name === "(root)") continue;
    const at = times[index] as number;
    const end = times[index + 1] ?? at;
    const last = spans.at(-1);
    if (last && at - last.to <= gapUs) last.to = end;
    else spans.push({ from: at, to: end });
  }
  return spans;
}

const sources = new Map<string, string[]>();
function snippet(node: ProfileNode): string {
  const url = node.callFrame.url;
  if (!url.includes("/out/main/")) return "";
  const path = url.replace(/^file:\/\//, "");
  let lines = sources.get(path);
  if (!lines) {
    try {
      lines = readFileSync(path, "utf8").split("\n");
    } catch {
      lines = [];
    }
    sources.set(path, lines);
  }
  const line = lines[node.callFrame.lineNumber] ?? "";
  const column = (node.callFrame as { columnNumber?: number }).columnNumber ?? 0;
  return line.slice(Math.max(0, column - 10), column + 150).replace(/\s+/g, " ");
}

/** For the top self frames between two stamps: the heaviest full path to each, with its app frames' source. */
function hotPaths(profile: Profile, fromUs: number, toUs: number): string[] {
  const { times, stackOf } = indexProfile(profile);
  const bySelf = new Map<string, number>();
  const byPath = new Map<string, { ms: number; stack: ProfileNode[] }>();
  for (let index = 0; index < profile.samples.length; index += 1) {
    const at = times[index] as number;
    if (at < fromUs || at > toUs) continue;
    const ms = ((times[index + 1] ?? at) - at) / 1000;
    const stack = stackOf(profile.samples[index] as number);
    const inner = stack[0];
    if (!inner) continue;
    const self = frameName(inner);
    bySelf.set(self, (bySelf.get(self) ?? 0) + ms);
    const key = `${self}|${stack.map((node) => node.id).join(",")}`;
    const entry = byPath.get(key) ?? { ms: 0, stack };
    entry.ms += ms;
    byPath.set(key, entry);
  }
  const out: string[] = [];
  const shown = new Set<string>();
  for (const [self, ms] of [...bySelf.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)) {
    if (ms < 3) continue;
    const heaviest = [...byPath.entries()]
      .filter(([key]) => key.startsWith(`${self}|`))
      .sort((a, b) => b[1].ms - a[1].ms)[0];
    if (!heaviest) continue;
    const frames = heaviest[1].stack.slice(0, -1).slice(0, 22);
    out.push(
      `[diag]   hot ${ms.toFixed(1)} ms ${self} (path ${heaviest[1].ms.toFixed(1)} ms): ${frames
        .map((node) => frameName(node))
        .join(" <- ")}`,
    );
    for (const node of frames) {
      const name = frameName(node);
      if (shown.has(name)) continue;
      const text = snippet(node);
      if (!text) continue;
      shown.add(name);
      out.push(`[diag]     src ${name}: ${text}`);
    }
  }
  return out;
}


type Spawn = { atUs: number; ms: number; cpuMs: number; file: string; args: string[]; stack: string };
type Saved = { wallAtStart: number; monoAtStart: number; spawns: Spawn[]; profile?: Profile };

async function say(page: Page, text: string): Promise<void> {
  const input = promptInput(page);
  await input.click();
  await input.fill(text);
  await input.press("Enter");
}

const callbackRuns = (profile: Profile, fromUs: number, toUs: number): string => {
  const { times, stackOf } = indexProfile(profile);
  const runs: { name: string; ms: number }[] = [];
  for (let index = 0; index < profile.samples.length; index += 1) {
    const at = times[index] as number;
    if (at < fromUs || at > toUs) continue;
    const ms = ((times[index + 1] ?? at) - at) / 1000;
    const stack = stackOf(profile.samples[index] as number).reverse().slice(1);
    const top = stack[0];
    if (!top) continue;
    const app = stack.filter((node) => node.callFrame.url.includes("/out/main/")).slice(0, 2);
    const name = `${frameName(top)}${app.length ? ` > ${app.map(frameName).join(" > ")}` : ""}`;
    const last = runs.at(-1);
    if (last && last.name === name) last.ms += ms;
    else runs.push({ name, ms });
  }
  return runs
    .filter((run) => run.ms >= 1)
    .map((run) => `${run.ms.toFixed(1)} ${run.name}`)
    .join("\n[diag]       ");
};

const subcommand = (spawn: Spawn) => {
  const args = spawn.args.filter((arg) => !arg.startsWith("-") && !arg.includes("/"));
  return `${spawn.file} ${args.slice(0, 2).join(" ")}`.trim();
};

function spawnsIn(saved: Saved, fromUs: number, toUs: number): string[] {
  const inside = saved.spawns.filter((spawn) => spawn.atUs >= fromUs && spawn.atUs <= toUs);
  const by = new Map<string, { count: number; ms: number; cpu: number }>();
  for (const spawn of inside) {
    const key = subcommand(spawn);
    const entry = by.get(key) ?? { count: 0, ms: 0, cpu: 0 };
    entry.count += 1;
    entry.ms += spawn.ms;
    entry.cpu += spawn.cpuMs;
    by.set(key, entry);
  }
  const lines = [
    `[diag]   spawns: ${inside.length}, ${inside.reduce((sum, spawn) => sum + spawn.ms, 0).toFixed(1)} ms wall, ${inside
      .reduce((sum, spawn) => sum + spawn.cpuMs, 0)
      .toFixed(1)} ms cpu in the native start; ${[...by.entries()]
      .sort((a, b) => b[1].ms - a[1].ms)
      .map(([key, entry]) => `${key} ${entry.count}x ${entry.ms.toFixed(1)}ms`)
      .join(" | ")}`,
  ];
  for (const spawn of inside.slice(0, 40))
    lines.push(
      `[diag]     +${((spawn.atUs - fromUs) / 1000).toFixed(1)} ${spawn.ms.toFixed(1)}ms (${spawn.cpuMs.toFixed(1)} cpu) ${subcommand(spawn)} :: ${spawn.stack.slice(0, 700)}`,
    );
  return lines;
}

function spawnStats(label: string, spawns: Spawn[]): string {
  const sorted = spawns.map((spawn) => spawn.ms).sort((a, b) => a - b);
  const cpu = spawns.map((spawn) => spawn.cpuMs).sort((a, b) => a - b);
  const by = new Map<string, number>();
  for (const spawn of spawns) by.set(subcommand(spawn), (by.get(subcommand(spawn)) ?? 0) + 1);
  return `[diag] ${label}: ${spawns.length} spawns; native start ms median ${sorted[sorted.length >> 1]?.toFixed(1)}, p90 ${sorted[Math.floor(sorted.length * 0.9)]?.toFixed(1)}, max ${sorted.at(-1)?.toFixed(1)}; cpu median ${cpu[cpu.length >> 1]?.toFixed(1)}, max ${cpu.at(-1)?.toFixed(1)}; ${[
    ...by.entries(),
  ]
    .sort((a, b) => b[1] - a[1])
    .map(([key, count]) => `${key} ${count}x`)
    .join(" | ")}`;
}

function scriptBurst(
  provider: { scriptFirstmateTurn: (input: never, calls: ScriptedCall[]) => { outcome: () => { state: string } } },
  words: string,
  titles: string[],
) {
  return provider.scriptFirstmateTurn(
    served({ kind: "user", origin: "captain", body: renderWake(captainTurn(words, false)) }) as never,
    titles.map(
      (title): ScriptedCall => ({
        name: "spawn_crewmate",
        args: {
          title,
          goal: mockSpawnGoal(title),
          user_words: `${SPAWN_PROMPT_MARKER} ${title}`,
          shape: { rigor_ask: "quick" },
        },
      }),
    ),
  );
}

test("diagnostic: where the nine-start burst spends its busiest turns on a captain-sized record", async () => {
  test.setTimeout(1_200_000);
  const userDataDir = scratchDir("infinitary-diag-burst-");
  await seedCaptainSizedRecord(userDataDir);
  const profileDir = scratchDir("infinitary-diag-profile-");
  mkdirSync(profileDir, { recursive: true });
  const profilePath = join(profileDir, "main.cpuprofile.json");
  const app = await launchApp({
    userDataDir,
    withMockProvider: true,
    env: { ...SHORT_TICK, INFINITARY_FREEZE_RECORDER: "1", INFINITARY_DIAG_PROFILE: profilePath },
  });
  const recordPath = appPathsFor(userDataDir).freezeRecordPath;
  try {
    const { page } = app;
    if (!app.mockProvider) throw new Error("The burst needs its scripted provider");
    for (const piece of ["the history", "the open messages", "the board"]) {
      await say(page, `${REACT_PROMPT_MARKER}: how is ${piece} going?`);
      await waitForFirstmateIdle(page);
    }
    const started = "Measure how the open messages are going";
    await say(page, `${SPAWN_PROMPT_MARKER} ${started}`);
    const startedKey = await taskKey(page, started);
    await expect(startedLine(page, startedKey).first()).toBeVisible({ timeout: 30_000 });
    await expect(reportLine(page, startedKey).first()).toBeVisible({ timeout: 30_000 });
    await waitForFirstmateIdle(page);
    await page.waitForTimeout(3_000);

    const rounds: { label: string; fromWall: number; toWall: number; profiled: boolean }[] = [];
    for (const [round, profiled] of [
      [1, true],
      [2, false],
      [3, true],
    ] as const) {
      const titles = Array.from(
        { length: 9 },
        (_, index) => `Measure open messages for burst ${round} audit ${index + 1}`,
      );
      const words = `Start the burst ${round} audits together.`;
      const burst = scriptBurst(app.mockProvider as never, words, titles);
      if (profiled)
        await app.app.evaluate(() =>
          (globalThis as unknown as { __infDiagStart: () => Promise<void> }).__infDiagStart(),
        );
      const fromWall = Date.now();
      await say(page, words);
      const draft = "How are the session audits coming along";
      await Promise.all([
        (async () =>
          Promise.all(
            (await taskKeys(page, titles)).map(async (key) => {
              await expect(startedLine(page, key).first()).toBeVisible({ timeout: 60_000 });
              await expect(reportLine(page, key).first()).toBeVisible({ timeout: 60_000 });
            }),
          ))(),
        (async () => {
          const input = promptInput(page);
          await input.click();
          await typeInto(input, draft, { delay: 20 });
          await expect(input).toHaveValue(draft);
          await input.fill("");
        })(),
      ]);
      await expect.poll(() => burst.outcome().state, { timeout: 60_000 }).toBe("closed");
      await waitForFirstmateIdle(page);
      const toWall = Date.now();
      rounds.push({ label: `burst ${round}`, fromWall, toWall, profiled });
      if (profiled) {
        await app.app.evaluate(() =>
          (globalThis as unknown as { __infDiagStop: () => Promise<string> }).__infDiagStop(),
        );
        copyFileSync(profilePath, join(profileDir, `burst-${round}.json`));
      }
      await page.waitForTimeout(5_000);
    }
    const live = (await app.app.evaluate(() =>
      (globalThis as unknown as { __infDiagSpawns: () => unknown }).__infDiagSpawns(),
    )) as Saved;
    const evidence = test.info().outputPath("evidence");
    mkdirSync(evidence, { recursive: true });
    cpSync(profileDir, join(evidence, "profiles"), { recursive: true });
    cpSync(join(builtAppDir(), "out", "main"), join(evidence, "out-main"), { recursive: true });
    const { wallAtStart, monoAtStart } = live;
    const monoOf = (wall: number) => monoAtStart + (wall - wallAtStart) * 1000;
    await expect
      .poll(() => readFreezes(recordPath).filter((line) => !("cpuMs" in line)).length)
      .toBe(0);
    const freezes = readFreezes(recordPath).filter((line): line is FreezeLine => "cpuMs" in line);
    for (const round of rounds) {
      const saved: Saved = round.profiled
        ? (JSON.parse(
            readFileSync(join(profileDir, `burst-${round.label.split(" ")[1]}.json`), "utf8"),
          ) as Saved)
        : live;
      const inRound = live.spawns.filter(
        (spawn) => spawn.atUs >= monoOf(round.fromWall) && spawn.atUs <= monoOf(round.toWall),
      );
      console.log(spawnStats(`${round.label} (${round.toWall - round.fromWall} ms)`, inRound));
      const stalls = freezes
        .filter((line) => {
          const at = Date.parse(line.at);
          return at >= round.fromWall && at <= round.toWall;
        })
        .sort((a, b) => b.cpuMs - a.cpuMs);
      console.log(
        `[diag] ${round.label}: ${stalls.length} stall(s); cpu ${stalls
          .slice(0, 20)
          .map((line) => line.cpuMs)
          .join(", ")}`,
      );
      for (const line of stalls.slice(0, 6)) {
        const fromUs = monoOf(Date.parse(line.at));
        const toUs = fromUs + line.wallMs * 1000;
        console.log(
          `[diag] ${round.label} stall ${line.at} cpu ${line.cpuMs} wall ${line.wallMs} ${JSON.stringify({
            frames: line.frames.slice(0, 12).map((frame) => `${frame.name} ${frame.file}:${frame.line}`),
            step: line.step,
            gc: line.gc,
            speed: line.speed,
            taskWrites: line.taskWrites,
            cpuShare: line.scheduling?.cpuShare,
            paging: line.paging,
            waits: line.waits,
            window: line.window,
          })}`,
        );
        for (const out of spawnsIn(live, fromUs - 2_000, toUs + 2_000)) console.log(out);
        if (round.profiled && saved.profile) {
          for (const out of summarize(saved.profile, fromUs - 2_000, toUs + 2_000, "profile within stall"))
            console.log(out);
          console.log(`[diag]   callbacks:\n[diag]       ${callbackRuns(saved.profile, fromUs - 2_000, toUs + 2_000)}`);
          for (const out of hotPaths(saved.profile, fromUs - 2_000, toUs + 2_000)) console.log(out);
        }
      }
    }
    expect(rounds.length).toBe(3);
  } finally {
    await app.close();
  }
});

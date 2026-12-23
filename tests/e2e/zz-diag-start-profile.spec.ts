import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { Session } from "node:inspector";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { FreezeLine } from "../../src/core/freeze/freezeRecorder";
import { CardService } from "../../src/core/orchestrator/cardService";
import { CrewSupervisor } from "../../src/core/orchestrator/crewSupervisor";
import { appPathsFor } from "../../src/core/paths";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { InboxStore } from "../../src/core/storage/inboxStore";
import { TaskEventStore } from "../../src/core/storage/taskEventStore";
import { TaskLinkStore } from "../../src/core/storage/taskLinkStore";
import { TaskCapture } from "../../src/core/tasks/taskCapture";
import { TaskGraph } from "../../src/core/tasks/taskGraph";
import { TaskService } from "../../src/core/tasks/taskService";
import { RepoRegistry } from "../../src/core/workspace/repoRegistry";
import type { WorkspaceService } from "../../src/core/workspace/workspaceService";
import { TERMINAL_HOME_ID } from "../../src/shared/terminalStep";
import { fakeBinding, fakeSessionFactory } from "../helpers/fakeSession";
import { readFreezes } from "../helpers/freezeRecord";
import { scratchDir } from "../helpers/scratchDirs";
import { seedCaptainSizedRecord } from "./captainSizedRecord";
import { builtAppDir, launchApp, SHORT_TICK } from "./launch";

// Diagnostic only (a tmp branch): where the freeze journey's start stalls spend
// their processor time on the captain-sized record.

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

function wrapCounts(targets: [string, { prototype: object }][]) {
  const counts = new Map<string, { calls: number; ms: number }>();
  for (const [label, target] of targets) {
    const proto = target.prototype as Record<string, unknown>;
    for (const key of Object.getOwnPropertyNames(proto)) {
      if (key === "constructor") continue;
      const descriptor = Object.getOwnPropertyDescriptor(proto, key);
      if (!descriptor || typeof descriptor.value !== "function") continue;
      const original = descriptor.value as (...args: unknown[]) => unknown;
      const name = `${label}.${key}`;
      proto[key] = function (this: unknown, ...args: unknown[]) {
        const start = performance.now();
        try {
          return original.apply(this, args);
        } finally {
          const entry = counts.get(name) ?? { calls: 0, ms: 0 };
          entry.calls += 1;
          entry.ms += performance.now() - start;
          counts.set(name, entry);
        }
      };
    }
  }
  return counts;
}

function post<T>(session: Session, method: string, params?: object): Promise<T> {
  return new Promise((resolve, reject) =>
    session.post(method, params ?? {}, (error, result) =>
      error ? reject(error) : resolve(result as T),
    ),
  );
}

async function workerCardsList(userDataDir: string) {
  const copyDir = scratchDir("infinitary-diag-cards-");
  for (const name of ["firstmate.db", "firstmate.db-wal", "firstmate.db-shm"])
    if (existsSync(join(userDataDir, name)))
      copyFileSync(join(userDataDir, name), join(copyDir, name));
  const paths = appPathsFor(copyDir);
  const db = openDatabase(copyDir);
  const now = () => Date.now();
  const sql = `SELECT json_type(data_json, '$.filed') AS filed FROM task_events
       WHERE task_id = ? AND kind = 'linked' AND ref = ?
       AND CASE WHEN json_valid(data_json) THEN json_extract(data_json, '$.type') END = ?
       ORDER BY at DESC, id DESC LIMIT 1`;
  console.log(
    `[diag] linkFiled plan: ${JSON.stringify(db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all("a", "b", "discovered-from"))}`,
  );
  console.log(
    `[diag] stats: ${JSON.stringify(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'sqlite_stat%'").all())}`,
  );
  const repos = new RepoRegistry(db, paths.fleetDir);
  const tasks = new TaskService({ db, repos, strict: true, now });
  tasks.delivery.terminalComputers.set(() => [{ id: TERMINAL_HOME_ID, name: "Home", opens: true }]);
  const cardStore = new CardStore(db);
  const inbox = new InboxStore(db, { now });
  const supervisor = new CrewSupervisor({
    sessions: { pi: fakeSessionFactory() },
    bind: async (accountId) => fakeBinding(accountId),
    workspace: {
      removeTaskWorktree: async () => {},
      retireTaskWorktree: async () => ({ outcome: "removed" as const, kept: null }),
    } as unknown as WorkspaceService,
    repos,
    tasks,
    cardStore,
    inbox,
    paths,
    now,
    broadcastEvent: () => {},
    broadcastCards: () => {},
  });
  const counts = wrapCounts([
    ["events", TaskEventStore],
    ["links", TaskLinkStore],
    ["graph", TaskGraph],
    ["capture", TaskCapture],
    ["cards", CardService],
  ]);
  const session = new Session();
  session.connect();
  try {
    await post(session, "Profiler.enable");
    await post(session, "Profiler.setSamplingInterval", { interval: 100 });
    const cpu = () => {
      const used = process.threadCpuUsage();
      return (used.user + used.system) / 1000;
    };
    await post(session, "Profiler.start");
    const fromUs = Number(process.hrtime.bigint() / 1000n);
    const start = cpu();
    const stack = supervisor.cards.ended.stack();
    const coldMs = cpu() - start;
    const toUs = Number(process.hrtime.bigint() / 1000n);
    const { profile } = await post<{ profile: Profile }>(session, "Profiler.stop");
    console.log(`[diag] worker cards stack cold: ${coldMs.toFixed(1)} ms cpu, ${stack.length} cards`);
    for (const line of summarize(profile, fromUs - 1000, toUs + 1000, "worker cold stack"))
      console.log(line);
    console.log(
      `[diag] worker cold counts: ${[...counts.entries()]
        .sort((a, b) => b[1].ms - a[1].ms)
        .slice(0, 40)
        .map(([name, entry]) => `${name} ${entry.calls}x ${entry.ms.toFixed(1)}ms`)
        .join(" | ")}`,
    );
    counts.clear();
    const warm: number[] = [];
    for (let run = 0; run < 5; run += 1) {
      const begin = cpu();
      supervisor.cards.ended.stack();
      warm.push(cpu() - begin);
    }
    console.log(`[diag] worker cards stack warm: ${warm.map((ms) => ms.toFixed(1)).join(", ")} ms cpu`);
    console.log(
      `[diag] worker warm counts (5 runs): ${[...counts.entries()]
        .sort((a, b) => b[1].ms - a[1].ms)
        .slice(0, 40)
        .map(([name, entry]) => `${name} ${entry.calls}x ${entry.ms.toFixed(1)}ms`)
        .join(" | ")}`,
    );
    // Per card task: the origin walk's time.
    const perTask: { id: string; ms: number }[] = [];
    for (const card of stack) {
      const taskId = card.taskId;
      if (!taskId) continue;
      const begin = performance.now();
      tasks.capture.originAbout(taskId);
      perTask.push({ id: taskId, ms: performance.now() - begin });
    }
    console.log(
      `[diag] origin walk per card task (warm): ${perTask
        .sort((a, b) => b.ms - a.ms)
        .slice(0, 15)
        .map((entry) => `${entry.id} ${entry.ms.toFixed(2)}ms`)
        .join(", ")}`,
    );
  } finally {
    session.disconnect();
    await supervisor.disposeAll();
    db.close();
    rmSync(copyDir, { recursive: true, force: true });
  }
}

test("diagnostic: where the start stalls spend their time on a captain-sized record", async () => {
  test.setTimeout(900_000);
  const userDataDir = scratchDir("infinitary-diag-start-");
  await seedCaptainSizedRecord(userDataDir);
  await workerCardsList(userDataDir);
  const profileDir = scratchDir("infinitary-diag-profile-");
  mkdirSync(profileDir, { recursive: true });
  const profilePath = join(profileDir, "main.cpuprofile.json");
  const launchedAt = Date.now();
  const app = await launchApp({
    userDataDir,
    withMockProvider: true,
    env: { ...SHORT_TICK, INFINITARY_FREEZE_RECORDER: "1", INFINITARY_DIAG_PROFILE: profilePath },
  });
  const launchedMs = Date.now() - launchedAt;
  try {
    const { page } = app;
    await page.waitForTimeout(8_000);
    const rendererBoard = await page.evaluate(
      () => (globalThis as unknown as { __infDiagBoard?: string[] }).__infDiagBoard ?? [],
    );
    for (const line of rendererBoard) console.log(`[diag] window board: ${line}`);
    const mainBoard = await app.app.evaluate(
      () => (globalThis as unknown as { __infDiagReq?: string[] }).__infDiagReq ?? [],
    );
    for (const line of mainBoard) console.log(`[diag] home board request: ${line}`);
    const listed: number[] = [];
    for (let run = 0; run < 3; run += 1) {
      const begin = Date.now();
      const length = await page.evaluate(() => window.infinitary.cards.list().then((all) => all.length));
      listed.push(Date.now() - begin);
      console.log(`[diag] cards.list from the window: ${length} cards`);
    }
    console.log(`[diag] launchApp took ${launchedMs} ms; window cards.list took ${listed.join(", ")} ms`);
    await page.waitForTimeout(2_000);
    await app.app.evaluate(() =>
      (globalThis as unknown as { __infDiagStop: () => Promise<string> }).__infDiagStop(),
    );
    const saved = JSON.parse(readFileSync(profilePath, "utf8")) as {
      wallAtStart: number;
      monoAtStart: number;
      profile: Profile;
    };
    const { wallAtStart, monoAtStart, profile } = saved;
    const evidence = test.info().outputPath("evidence");
    mkdirSync(evidence, { recursive: true });
    copyFileSync(profilePath, join(evidence, "main.cpuprofile.json"));
    cpSync(join(builtAppDir(), "out", "main"), join(evidence, "out-main"), { recursive: true });
    const monoOf = (wall: number) => monoAtStart + (wall - wallAtStart) * 1000;
    const wallOf = (mono: number) => wallAtStart + (mono - monoAtStart) / 1000;
    console.log(
      `[diag] profile ${(profile.endTime - profile.startTime) / 1000} ms, ${profile.samples.length} samples, start offset ${(profile.startTime - monoAtStart) / 1000} ms`,
    );
    const freezes = readFreezes(appPathsFor(userDataDir).freezeRecordPath).filter(
      (line): line is FreezeLine => "cpuMs" in line,
    );
    const busiest = freezes.toSorted((a, b) => b.cpuMs - a.cpuMs).slice(0, 12);
    for (const line of busiest) {
      const fromWall = Date.parse(line.at);
      console.log(
        `[diag] stall ${line.at} cpu ${line.cpuMs} wall ${line.wallMs} ${JSON.stringify({
          ...line,
          build: undefined,
          system: undefined,
          frames: line.frames.slice(0, 10),
        })}`,
      );
      for (const out of summarize(
        profile,
        monoOf(fromWall) - 5_000,
        monoOf(fromWall + line.wallMs) + 5_000,
        `profile within stall ${line.at}`,
      ))
        console.log(out);
      for (const out of hotPaths(
        profile,
        monoOf(fromWall) - 5_000,
        monoOf(fromWall + line.wallMs) + 5_000,
      ))
        console.log(out);
    }
    const spans = busySpans(profile, 1_000)
      .filter((span) => span.to - span.from >= 100_000)
      .sort((a, b) => b.to - b.from - (a.to - a.from))
      .slice(0, 12);
    for (const span of spans)
      for (const out of summarize(
        profile,
        span.from,
        span.to,
        `busy span at ${new Date(wallOf(span.from)).toISOString()} for ${((span.to - span.from) / 1000).toFixed(1)} ms`,
      ))
        console.log(out);
    expect(profile.samples.length).toBeGreaterThan(0);
  } finally {
    await app.close();
  }
});

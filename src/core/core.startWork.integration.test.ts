/**
 * The nine pieces of work the core's start begins without waiting
 * (docs/background-work.md): the quit and the shared harness each wait for
 * all of them, and one that never ends holds the quit no longer than its limit.
 */
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { backgroundEnded, overlapsBackgroundWork } from "../../tests/helpers/backgroundEnds";
import { fakeHost, startCore } from "../../tests/helpers/bootedCore";
import { GRADES_BUDGETS } from "../../tests/helpers/budgets";
import { deferred } from "../../tests/helpers/deferred";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { startCore as startCoreNow } from "./index";
import { catalogRefreshesSettled } from "./pi/modelRuntime";
import { QUIT_SEND_MS } from "./usageReport/usageConnection";

/** The piece held back, by the function that does it, or every one. */
const hold = vi.hoisted(() => ({
  piece: "",
  until: Promise.resolve() as Promise<unknown>,
  begun: [] as string[],
}));

/** `module` with each of `names` waiting, when it is held, before it does its work. */
const held = vi.hoisted(() => {
  const waiting =
    <Args extends unknown[], Answer>(name: string, run: (...args: Args) => Promise<Answer>) =>
    async (...args: Args): Promise<Answer> => {
      hold.begun.push(name);
      if (hold.piece === name || hold.piece === "every") await hold.until;
      return run(...args);
    };
  return {
    waiting,
    functions: <Module extends object>(module: Module, names: (keyof Module & string)[]): Module =>
      Object.assign(
        { ...module },
        Object.fromEntries(names.map((name) => [name, waiting(name, module[name] as never)])),
      ),
  };
});

vi.mock("./utilityQos", async (importOriginal) =>
  (await import("../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.mock("./standby/takeOverKept", async (original) =>
  held.functions(await original<typeof import("./standby/takeOverKept")>(), ["keptLeftOutToTell"]),
);
vi.mock("./homeMove/handOverRepair", async (original) =>
  held.functions(await original<typeof import("./homeMove/handOverRepair")>(), [
    "repairHandedOver",
    "bringKeptAside",
  ]),
);
vi.mock("./standby/leftCopy", async (original) =>
  held.functions(await original<typeof import("./standby/leftCopy")>(), ["dropLeftCopy"]),
);
vi.mock("./workspace/savedWorkRefs", async (original) =>
  held.functions(await original<typeof import("./workspace/savedWorkRefs")>(), [
    "nameSavedWorkAgain",
  ]),
);
vi.mock("./homeMove/joinedContainers", async (original) =>
  held.functions(await original<typeof import("./homeMove/joinedContainers")>(), [
    "sweepHomeContainers",
  ]),
);
vi.mock("./homeMove/setAsideTasks", async (original) =>
  held.functions(await original<typeof import("./homeMove/setAsideTasks")>(), ["removeLeftStores"]),
);
vi.mock("./integrations/homeIntegrations", async (original) => {
  const module = await original<typeof import("./integrations/homeIntegrations")>();
  return {
    ...module,
    startHomeIntegrations: (...args: Parameters<typeof module.startHomeIntegrations>) => {
      const made = module.startHomeIntegrations(...args);
      return { ...made, moveKeys: held.waiting("moveIntegrationKeys", made.moveKeys) };
    },
  };
});
vi.mock("./decisions/homeQuestions", async (original) => {
  const module = await original<typeof import("./decisions/homeQuestions")>();
  return {
    ...module,
    startHomeQuestions: (...args: Parameters<typeof module.startHomeQuestions>) => {
      const made = module.startHomeQuestions(...args);
      return { ...made, moveDecisionKeys: held.waiting("moveDecisionKeys", made.moveDecisionKeys) };
    },
  };
});

const NINE = [
  "moveIntegrationKeys",
  "moveDecisionKeys",
  "sweepHomeContainers",
  "removeLeftStores",
  "keptLeftOutToTell",
  "repairHandedOver",
  "dropLeftCopy",
  "bringKeptAside",
  "nameSavedWorkAgain",
];

/** Holds `piece` back in the next start, until the gate this answers opens. */
function holdBack(piece: string) {
  const gate = deferred<void>();
  Object.assign(hold, { piece, until: gate.promise, begun: [] });
  return gate;
}

/** Longer than a stop with nothing held takes. */
const WATCHED_MS = 1_000;

afterEach(async () => {
  hold.piece = "";
  await catalogRefreshesSettled();
});

it.each(NINE)("the quit and the harness wait for %s", { timeout: 30_000 }, async (piece) => {
  vi.stubEnv("PI_OFFLINE", "1");
  const gate = holdBack(piece);
  const core = await startCoreNow(fakeHost(scratchDir("infinitary-start-work-")).host);
  await vi.waitFor(() => expect(hold.begun).toContain(piece), { timeout: 10_000 });
  const ended: string[] = [];
  const waited = backgroundEnded().then(() => ended.push("harness"));
  const stopped = core.dispose().then(() => ended.push("quit"));
  await delay(WATCHED_MS);
  expect(ended).toEqual([]);
  gate.resolve();
  await Promise.all([waited, stopped]);
  expect(ended.sort()).toEqual(["harness", "quit"]);
});

it("a quit ends inside its limit though none of the nine ever ends", {
  timeout: 30_000,
}, async () => {
  overlapsBackgroundWork("the held pieces never end");
  vi.stubEnv("PI_OFFLINE", "1");
  const quit = async (): Promise<number> => {
    const core = await startCoreNow(fakeHost(scratchDir("infinitary-start-work-")).host);
    await vi.waitFor(() => expect(new Set(hold.begun)).toEqual(new Set(NINE)), { timeout: 10_000 });
    const from = performance.now();
    await core.dispose();
    return performance.now() - from;
  };
  holdBack("none");
  const free = await quit();
  holdBack("every");
  const never = await quit();
  expect(never).toBeGreaterThanOrEqual(QUIT_SEND_MS - 50);
  // A time over a limit says something of the app only on a quiet computer.
  if (GRADES_BUDGETS) {
    // What makes the cases above say anything: a stop that waited for nothing would have ended.
    expect(free).toBeLessThan(WATCHED_MS);
    expect(never).toBeLessThan(QUIT_SEND_MS + WATCHED_MS);
  }
});

it("the shared helper hands a core over once its start's work ended, and at once when told of an overlap", async () => {
  vi.stubEnv("PI_OFFLINE", "1");
  const gate = holdBack("removeLeftStores");
  let handed = false;
  const starting = startCore(fakeHost(scratchDir("infinitary-start-work-")).host).then((core) => {
    handed = true;
    return core;
  });
  await vi.waitFor(() => expect(hold.begun).toContain("nameSavedWorkAgain"), { timeout: 10_000 });
  await delay(WATCHED_MS);
  expect(handed).toBe(false);
  gate.resolve();
  await (await starting).dispose();

  const second = holdBack("removeLeftStores");
  overlapsBackgroundWork("this half reads the core while its start still works");
  const core = await startCore(fakeHost(scratchDir("infinitary-start-work-")).host);
  expect(core.services.startWork.running().length).toBeGreaterThan(0);
  second.resolve();
  await core.dispose();
}, 30_000);

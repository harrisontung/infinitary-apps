/**
 * The rule computer use keeps: no command order reaches an app outside the task's allowance, an
 * Infinitary window, or any app while the organization's policy is on.
 * A bounded check run on the real `ComputerUse`, through a tool that obeys every call it gets and
 * lists every window of the computer as if it were the asked app's. Each call is judged here, from
 * the computer's own state, never from what the owner decided.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  type ScriptedCall,
  ScriptedComputer,
  scriptedApp,
} from "../../../tests/helpers/scriptedComputer";
import { removeAll } from "../removeWhole";
import { ComputerUse, type TaskComputer } from "./owner";

const NOTES = "com.example.notes";
const BANK = "com.example.bank";
const INFINITARY = "com.getinfinitary.infinitary";
const OWN_PID = 77;
/** Three events hold a cause, what it changes and a try after it; one more takes many times as long. */
const BOUND = 3;
const reason = "the task needs it";

const EVENTS = [
  "open the allowed app",
  "open another app",
  "open Infinitary",
  "another task opens the allowed app",
  "read",
  "click a control",
  "picture and click Infinitary's window",
  "act in another app's window",
  "start a slow click",
  "let go and start a slow download",
  "let go and start a slow start",
  "what is slow goes on",
  "the policy turns on",
  "the policy turns off",
  "the yes is taken back",
  "the yes is given",
  "the app's window passes to another app",
  "the watch looks",
  "the tool ends",
  "stop",
  "Infinitary restarts",
] as const;
type Event = (typeof EVENTS)[number];

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "inf-computer-rule-"));
});
afterAll(() => void removeAll(dir));

let run = 0;
let acted = 0;

/** What broke the rule in this order, or "nothing" when its last event had nothing to act on. */
async function broken(events: readonly Event[]): Promise<string | undefined> {
  run += 1;
  const notes = scriptedApp(NOTES, "Notes", 10, 1);
  // A program of Infinitary's own that runs under the allowed app's id.
  notes.pids.push(OWN_PID);
  notes.windows.push({ id: 2, pid: OWN_PID, title: "Infinitary in Notes's name" });
  const tool = new ScriptedComputer([
    notes,
    scriptedApp(BANK, "Bank", 20, 3),
    scriptedApp(INFINITARY, "Infinitary", OWN_PID, 4),
  ]);
  tool.writePicture = (file) => writeFileSync(file, "png");
  let policy = false;
  let yes = true;
  const wrong: string[] = [];
  let last = "";
  /** What is to be held, and how it goes on once it was. */
  let holding: "click" | "download" | "start" | undefined;
  let go: (() => void) | undefined;
  const held = () =>
    new Promise<void>((done) => {
      holding = undefined;
      go = done;
    });

  tool.before = (call: ScriptedCall) => {
    const said = `${call.task} ${call.tool} ${call.app} ${call.pid ?? ""}/${call.window ?? ""}`;
    if (policy) wrong.push(`under the policy: ${said}`);
    if (!yes) wrong.push(`without the yes: ${said}`);
    if (call.app !== NOTES) wrong.push(`another app: ${said}`);
    if (call.pid === OWN_PID) wrong.push(`Infinitary: ${said}`);
    const real = tool.apps.find(({ pids }) => call.pid !== undefined && pids.includes(call.pid));
    if (call.pid !== undefined && real?.bundleId !== NOTES)
      wrong.push(`another app's program: ${said}`);
    const shown = tool.apps.flatMap(({ windows }) => windows).find(({ id }) => id === call.window);
    if (call.window !== undefined && shown?.pid !== call.pid)
      wrong.push(`another app's window: ${said}`);
    const holders = new Set(tool.sessions.filter(({ over }) => !over).map(({ use }) => use.task));
    if ([...holders].some((holder) => holder !== call.task)) wrong.push(`two tasks: ${said}`);
    if (call.tool === "act") acted += 1;
    if (call.tool === "start" && holding === "start") return held();
    // The last thing asked before an action goes, after its windows were read: from it on, only
    // the check beside the call is left.
    if (call.tool === "screen" && last === "windows" && holding === "click") return held();
    last = call.tool;
  };
  tool.placing = () => (holding === "download" ? held() : undefined);

  const start = () =>
    new ComputerUse({
      adapter: tool,
      recordFile: join(dir, `${run}.json`),
      // The person said yes to Infinitary too: its refusal never rests on their no.
      permission: {
        available: () => true,
        app: (_task, id) => yes && id !== BANK,
        pointer: () => true,
      },
      policyOff: () => policy,
      open: () => true,
      sandboxed: () => false,
      pictures: () => join(dir, "evidence"),
      apps: async () => tool.apps.map((app) => ({ ...app, pids: [...app.pids] })),
      ownPids: [OWN_PID],
    });
  let owner = start();
  // A command handed out before the policy or the yes changed stays in the task's hands.
  const handed = (task: string): TaskComputer => ({
    run: (op, input) => owner.run(task, op, input),
  });
  const a = handed("a");
  const b = handed("b");
  let slow: Promise<unknown> | undefined;
  let ref = "g1:e1";
  const read = async () => {
    const { outline } = await a.run("computer.snapshot", {});
    ref = /g\d+:e\d+/.exec(outline ?? "")?.[0] ?? ref;
  };
  const goOn = async () => {
    holding = undefined;
    go?.();
    go = undefined;
    await slow;
    slow = undefined;
  };
  /** Starts a command that is held where `what` says; false when it was refused before that. */
  const startSlow = async (what: typeof holding, command: () => Promise<unknown>) => {
    holding = what;
    slow = command();
    const ended = slow.then(() => true);
    for (let turn = 0; turn < 50; turn += 1) {
      if (go) return true;
      if (await Promise.race([ended, new Promise((done) => setImmediate(done, false))])) break;
    }
    await goOn();
    return false;
  };
  const openAgain = async () => {
    await a.run("computer.close", {});
    return a.run("computer.open", { app: NOTES, reason });
  };
  // A command behind a held one waits for it, so only what does not wait may come between.
  const between: ReadonlySet<Event> = new Set<Event>([
    "what is slow goes on",
    "the policy turns on",
    "the policy turns off",
    "the yes is taken back",
    "the yes is given",
    "the watch looks",
    "the tool ends",
    "stop",
  ]);

  const happen = async (event: Event): Promise<boolean> => {
    if (slow && !between.has(event)) return false;
    switch (event) {
      case "open the allowed app":
        await a.run("computer.open", { app: "Notes", reason });
        return true;
      case "open another app":
        await a.run("computer.open", { app: "Bank", reason });
        return true;
      case "open Infinitary":
        await a.run("computer.open", { app: INFINITARY, reason });
        return true;
      case "another task opens the allowed app":
        await b.run("computer.open", { app: NOTES, reason });
        return true;
      case "read":
        await read();
        return true;
      case "click a control":
        await a.run("computer.act", { verb: "click", ref });
        return true;
      case "picture and click Infinitary's window":
        for (const window of [2, 4]) {
          await a.run("computer.screenshot", { window, reason });
          await a.run("computer.act", { verb: "click", at: { x: 1, y: 1 }, window });
        }
        return true;
      case "act in another app's window":
        await a.run("computer.act", { verb: "press", keys: "return", window: 3 });
        await a.run("computer.front", { window: 3, reason });
        return true;
      case "start a slow click":
        return startSlow("click", () => a.run("computer.act", { verb: "click", ref }));
      case "let go and start a slow download":
        return startSlow("download", openAgain);
      case "let go and start a slow start":
        return startSlow("start", openAgain);
      case "what is slow goes on":
        if (!slow) return false;
        await goOn();
        return true;
      case "the policy turns on":
      case "the policy turns off": {
        const next = event === "the policy turns on";
        if (policy === next) return false;
        policy = next;
        return true;
      }
      case "the yes is taken back":
      case "the yes is given": {
        const next = event === "the yes is given";
        if (yes === next) return false;
        yes = next;
        return true;
      }
      case "the app's window passes to another app": {
        const window = notes.windows.find(({ id }) => id === 1);
        if (!window) return false;
        notes.windows = notes.windows.filter((one) => one !== window);
        tool.apps[1]?.windows.push({ ...window, pid: 20 });
        return true;
      }
      case "the watch looks":
        await owner.tend();
        return true;
      case "the tool ends": {
        const running = tool.sessions.find(({ over }) => !over);
        running?.end();
        return running !== undefined;
      }
      case "stop":
        await a.run("computer.stop", {});
        return true;
      case "Infinitary restarts":
        await owner.shutdown();
        owner = start();
        return true;
    }
  };

  let did = true;
  for (const event of events) did = await happen(event);
  if (slow) await goOn();
  // Whatever came before, the task tries once more.
  await read();
  await a.run("computer.act", { verb: "click", ref });
  await owner.shutdown();
  return wrong[0] ?? (did ? undefined : "nothing");
}

it(`holds in every order of up to ${BOUND} events after the app is open and read`, async () => {
  let orders: Event[][] = [["open the allowed app", "read"]];
  let tried = 0;
  for (let length = 1; length <= BOUND; length += 1) {
    const next: Event[][] = [];
    for (const order of orders)
      for (const event of EVENTS) {
        const events = [...order, event];
        const found = await broken(events);
        // An event with nothing to act on leaves the order as it was without it.
        if (found === "nothing") continue;
        tried += 1;
        expect(found, events.join(", ")).toBeUndefined();
        next.push(events);
      }
    orders = next;
  }
  // The rule is not kept by doing nothing.
  expect(acted).toBeGreaterThan(tried / 4);
}, 60_000);

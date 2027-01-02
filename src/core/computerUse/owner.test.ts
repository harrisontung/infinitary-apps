import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ScriptedComputer, scriptedApp } from "../../../tests/helpers/scriptedComputer";
import { removeAll } from "../removeWhole";
import { ToolRefused } from "./adapter";
import { ComputerUse, type ComputerUseOptions, type TaskComputer } from "./owner";
import { NOTHING_ALLOWED } from "./permission";

const NOTES = "com.example.notes";
const MAIL = "com.example.mail";
const why = { reason: "the task is about it" };

let dir: string;
let tool: ScriptedComputer;
let off: boolean;
let closed: Set<string>;
let sandboxed: boolean;
let allowed: Set<string>;
let pointer: boolean;
let owner: ComputerUse;

function start(more: Partial<ComputerUseOptions> = {}): ComputerUse {
  return new ComputerUse({
    adapter: tool,
    recordFile: join(dir, "record.json"),
    permission: {
      available: () => true,
      app: (_task, id) => allowed.has(id),
      pointer: () => pointer,
    },
    policyOff: () => off,
    open: (task) => !closed.has(task),
    sandboxed: () => sandboxed,
    pictures: (task) => join(dir, task, "evidence"),
    apps: async () => tool.apps.map((app) => ({ ...app })),
    ownPids: [77],
    limits: { readMs: 400, actMs: 400, startMs: 400, installMs: 400, pollMs: 5 },
    ...more,
  });
}

function task(id = "a"): TaskComputer {
  const granted = owner.forTask(id);
  if (!granted) throw new Error("the task has no command");
  return granted;
}

const click = (ref = "@g1:e1") => task().run("computer.act", { verb: "click", ref });
const open = (app = "Notes", id = "a") => task(id).run("computer.open", { app, ...why });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inf-computer-"));
  tool = new ScriptedComputer([
    scriptedApp(NOTES, "Notes", 10, 1, 2),
    scriptedApp(MAIL, "Mail", 20, 3),
    scriptedApp("com.getinfinitary.infinitary", "Infinitary", 77, 4),
  ]);
  tool.writePicture = (file) => writeFileSync(file, "png");
  off = false;
  closed = new Set();
  sandboxed = false;
  allowed = new Set([NOTES]);
  pointer = false;
  owner = start();
});
afterEach(async () => {
  await owner.shutdown();
  removeAll(dir);
});

it("reads a window of the allowed app and clicks a control of it behind other windows", async () => {
  expect(await open()).toMatchObject({ data: { windows: [{ window: 1 }, { window: 2 }] } });
  const { outline } = await task().run("computer.snapshot", {});
  expect(outline).toContain('[g1:e1] button "Save"');
  expect(outline).toContain('[g1:e2] text field "Name"');
  expect((await click()).refused).toBeUndefined();
  expect(tool.acts()).toMatchObject([
    {
      app: NOTES,
      pid: 10,
      window: 1,
      foreground: false,
      act: { row: expect.stringMatching(/:1$/) },
    },
  ]);
});

it("starts an app that is not running, through the tool", async () => {
  tool.apps[0] = scriptedApp(NOTES, "Notes", 0);
  expect(await open()).toMatchObject({
    text: "Opened Notes.",
    data: { windows: [{ window: 901 }] },
  });
});

it("gives no task the command while the person has allowed nothing", () => {
  expect(start({ permission: NOTHING_ALLOWED }).forTask("a")).toBeUndefined();
});

it("refuses an app the person did not allow, before the tool is placed or started", async () => {
  expect(await open("Mail")).toMatchObject({ refused: "refused" });
  expect(tool.copy).toBe(false);
  expect(tool.calls).toEqual([]);
});

it.each(["Infinitary", "com.apple.SecurityAgent", "com.apple.loginwindow"])(
  "refuses %s by name, even with a yes",
  async (app) => {
    allowed = new Set([
      "com.getinfinitary.infinitary",
      "com.apple.SecurityAgent",
      "com.apple.loginwindow",
    ]);
    expect(await open(app)).toMatchObject({
      refused: "refused",
      text: expect.stringContaining("is not available"),
    });
    expect(tool.calls).toEqual([]);
  },
);

it("keeps one app to a task and one task to an app, until it is let go or its task closes", async () => {
  allowed.add(MAIL);
  await open();
  expect((await open("Mail")).text).toContain("one app at a time");
  expect((await open("Notes", "b")).text).toContain("Another task is using Notes");
  await task().run("computer.close", {});
  expect((await open("Notes", "b")).refused).toBeUndefined();
  closed.add("b");
  await owner.tend();
  expect(tool.sessions.every(({ over }) => over)).toBe(true);
  expect((await open()).refused).toBeUndefined();
});

it("never reaches a window the tool lists for another app", async () => {
  await open();
  for (const window of [3, 4]) {
    expect((await task().run("computer.snapshot", { window })).refused).toBe("invalid");
    expect((await task().run("computer.screenshot", { window, ...why })).refused).toBe("invalid");
    expect(
      (await task().run("computer.act", { verb: "press", keys: "return", window })).refused,
    ).toBe("invalid");
  }
  expect(tool.calls.filter((call) => call.window !== undefined)).toEqual([]);
});

it("pictures the app's window into the task's evidence folder, and takes points only inside it", async () => {
  await open();
  const at = (x: number) => task().run("computer.act", { verb: "click", at: { x, y: 5 } });
  expect((await at(5)).text).toContain("no picture yet");
  const { data } = await task().run("computer.screenshot", why);
  expect(dirname(String(data?.picture))).toBe(join(dir, "a", "evidence"));
  expect((await at(200)).refused).toBe("invalid");
  expect((await at(199)).refused).toBeUndefined();
  expect(tool.acts()).toHaveLength(1);
});

it("does nothing on a ref from an older outline, or on a row that came with the command", async () => {
  await open();
  await task().run("computer.snapshot", {});
  await task().run("computer.snapshot", {});
  expect((await click()).text).toContain("older outline");
  expect(tool.acts()).toEqual([]);
  await task().run("computer.act", { verb: "press", keys: "return", row: "s1:9" } as never);
  expect(tool.acts()[0]?.act).toEqual({ verb: "press", keys: "return" });
});

it("does nothing while the screen is locked", async () => {
  tool.locked = true;
  tool.apps[0] = scriptedApp(NOTES, "Notes", 0);
  expect((await open()).text).toContain("locked");
  // Nothing was opened, so the app is not held either.
  expect((await task().run("computer.status", {})).data).toEqual({ app: "none open" });
  tool.apps[0] = scriptedApp(NOTES, "Notes", 10, 1, 2);
  tool.locked = false;
  await open();
  await task().run("computer.snapshot", {});
  tool.locked = true;
  expect((await click()).text).toContain("locked");
  const sent = tool.calls.length;
  for (const answer of [
    await task().run("computer.windows", {}),
    await task().run("computer.snapshot", {}),
    await task().run("computer.wait", { seconds: 1, text: "Save" }),
    await task().run("computer.screenshot", why),
  ])
    expect(answer.text).toContain("locked");
  expect(tool.calls.slice(sent).every(({ tool: name }) => name === "screen")).toBe(true);
  expect(tool.calls.some(({ tool: name }) => name === "act" || name === "launch")).toBe(false);
});

it("refuses a sandboxed task by name", async () => {
  sandboxed = true;
  expect((await open()).text).toContain("sandbox");
  expect(tool.calls).toEqual([]);
});

it("refuses what pastes, pictures the screen or leaves the app", async () => {
  await open();
  for (const keys of ["cmd+v", "cmd+shift+4", "cmd+tab", "ctrl+left"])
    expect((await task().run("computer.act", { verb: "press", keys })).refused, keys).toBe(
      "refused",
    );
  expect(
    (await task().run("computer.act", { verb: "menu", path: ["Edit", "Paste"] })).refused,
  ).toBe("refused");
  expect(tool.acts()).toEqual([]);
});

it.each(["ends", "never answers"])(
  "calls an action unknown when its tool %s, and sends it once",
  async (how) => {
    await open();
    await task().run("computer.snapshot", {});
    tool.before = ({ tool: name }) => {
      if (name !== "act") return;
      if (how === "ends") tool.sessions.at(-1)?.end();
      return new Promise(() => {});
    };
    expect(await click()).toMatchObject({
      refused: "unknown",
      text: expect.stringContaining("may or may not have happened"),
    });
    tool.before = () => undefined;
    // Told already: the next command runs, on a new tool, and the action is not sent again.
    expect((await task().run("computer.snapshot", {})).refused).toBeUndefined();
    expect(tool.sessions).toHaveLength(2);
    expect(tool.acts()).toHaveLength(1);
  },
);

it("tells a task once, after a restart, that its action's outcome is unknown", async () => {
  await open();
  await task().run("computer.snapshot", {});
  let sent = () => {};
  const going = new Promise<void>((done) => {
    sent = done;
  });
  tool.before = ({ tool: name }) => {
    if (name !== "act") return;
    sent();
    return new Promise(() => {});
  };
  const cut = click();
  await going;
  tool.before = () => undefined;
  const before = owner;
  owner = start();
  expect(await task().run("computer.windows", {})).toMatchObject({ refused: "unknown" });
  expect((await task().run("computer.windows", {})).refused).toBeUndefined();
  expect(tool.acts()).toHaveLength(1);
  await before.shutdown();
  await cut;
});

it("refuses every command under the policy, ends what runs and deletes the copy", async () => {
  await open();
  const mine = task();
  off = true;
  await owner.tend();
  expect(tool.sessions.map(({ over }) => over)).toEqual([true]);
  expect(tool.copy).toBe(false);
  const sent = tool.calls.length;
  const asks = [
    mine.run("computer.status", {}),
    mine.run("computer.apps", {}),
    mine.run("computer.open", { app: "Notes", ...why }),
    mine.run("computer.windows", {}),
    mine.run("computer.snapshot", {}),
    mine.run("computer.screenshot", why),
    mine.run("computer.act", { verb: "press", keys: "return" }),
    mine.run("computer.wait", { seconds: 1 }),
    mine.run("computer.front", why),
    mine.run("computer.close", {}),
    mine.run("computer.stop", {}),
  ];
  for (const answer of await Promise.all(asks))
    expect(answer).toMatchObject({
      refused: "locked",
      text: expect.stringContaining("disableComputerUse"),
    });
  // A task opened under the policy hears it too, not that there is no such command.
  expect(await task("new").run("computer.apps", {})).toMatchObject({ refused: "locked" });
  expect(tool.calls).toHaveLength(sent);
});

it("stops at once while an action runs, and says its outcome is unknown", async () => {
  await open();
  await task().run("computer.snapshot", {});
  let answered: Promise<unknown> | undefined;
  tool.before = ({ tool: name }) => {
    if (name !== "act") return;
    answered = task().run("computer.stop", {});
    return new Promise(() => {});
  };
  const acted = click();
  const queued = task().run("computer.windows", {});
  expect(await acted).toMatchObject({ refused: "unknown" });
  expect(await answered).toMatchObject({ text: expect.stringContaining("unknown outcome") });
  // A command given before the stop does not start the work again.
  expect((await queued).text).toContain("stopped before this command ran");
  expect(tool.sessions).toHaveLength(1);
});

it.each(["download", "start"])(
  "stops at once during a slow %s, and a quit leaves no tool",
  async (slow) => {
    // Longer than the test may take, so only a stop ends the wait.
    owner = start({ limits: { installMs: 60_000, startMs: 60_000 } });
    let goOn = () => {};
    let waits = () => {};
    const waiting = new Promise<void>((done) => {
      waits = done;
    });
    const held = () =>
      new Promise<void>((done) => {
        goOn = done;
        waits();
      });
    if (slow === "download") tool.placing = held;
    else tool.before = ({ tool: name }) => (name === "start" ? held() : undefined);
    const opening = open();
    await waiting;
    expect((await task().run("computer.stop", {})).text).toContain("stopped");
    expect((await opening).refused).toBe("refused");
    let quit = false;
    const quitting = owner.shutdown().then(() => {
      quit = true;
    });
    await new Promise((done) => setImmediate(done));
    // A download runs in this program and ends with it; a tool that starts is waited for.
    expect(quit).toBe(slow === "download");
    goOn();
    await quitting;
    expect(tool.sessions.every(({ over }) => over)).toBe(true);
  },
);

it.each(["stop", "policy"])(
  "begins no download when the %s comes as open writes its record",
  async (what) => {
    let downloads = 0;
    tool.placing = () => {
      downloads += 1;
    };
    let came: Promise<unknown> | undefined;
    const app = () => {
      // Asked in the same step as the record is set, so this runs while it is being written.
      if (!came)
        came = Promise.resolve().then(() => {
          if (what === "policy") off = true;
          else return task().run("computer.stop", {});
        });
      return true;
    };
    owner = start({ permission: { available: () => true, app, pointer: () => false } });
    expect((await open()).refused).toBe(what === "policy" ? "locked" : "refused");
    await came;
    expect(downloads).toBe(0);
    off = false;
    expect((await task().run("computer.status", {})).data).toEqual({ app: "none open" });
  },
);

it("ends a tool that starts after it was given up", async () => {
  owner = start({ limits: { startMs: 5 } });
  let signal: AbortSignal | undefined;
  let goOn = () => {};
  const real = tool.start.bind(tool);
  tool.start = async (use, given) => {
    signal = given;
    await new Promise<void>((done) => {
      goOn = done;
    });
    // A tool that answers all the same.
    return real(use, new AbortController().signal);
  };
  expect((await open()).text).toContain("did not start in time");
  expect(signal?.aborted).toBe(true);
  goOn();
  await owner.shutdown();
  expect(tool.sessions.map(({ over }) => over)).toEqual([true]);
});

it("still tells of an unknown outcome when the watch lets the app go first", async () => {
  writeFileSync(
    join(dir, "record.json"),
    JSON.stringify({
      version: 1,
      uses: { a: { app: { bundleId: NOTES, name: "Notes" }, sent: "click @g1:e1" } },
    }),
  );
  allowed = new Set();
  await owner.tend();
  expect(await task().run("computer.apps", {})).toMatchObject({ refused: "unknown" });
  expect((await task().run("computer.apps", {})).refused).toBeUndefined();
});

it("leaves the window behind when the pointer's yes is taken back as the record is written", async () => {
  await open();
  let asked = 0;
  owner = start({
    permission: { available: () => true, app: () => true, pointer: () => ++asked === 1 },
  });
  expect((await task().run("computer.front", why)).text).toContain("has not allowed it");
  expect(tool.calls.some(({ tool: name }) => name === "front")).toBe(false);
  // Nothing was sent, so nothing is unknown.
  expect((await task().run("computer.windows", {})).refused).toBeUndefined();
});

it("lists no app that is a part of another one", async () => {
  tool.apps.push({
    ...scriptedApp("com.example.notes.updater", "Updater", 30),
    path: "/Applications/Notes.app/Contents/Updater.app",
  });
  expect(JSON.stringify(await task().run("computer.apps", {}))).not.toContain("Updater");
});

it("gives the pointer to one task at a time, and only with the person's yes", async () => {
  allowed.add(MAIL);
  await open();
  await open("Mail", "b");
  const front = (id: string) => task(id).run("computer.front", why);
  expect((await front("a")).text).toContain("has not allowed it");
  pointer = true;
  expect((await front("a")).refused).toBeUndefined();
  expect((await front("b")).text).toContain("Another task has the pointer");
  await task().run("computer.act", { verb: "press", keys: "return" });
  await task("b").run("computer.act", { verb: "press", keys: "return" });
  expect(tool.acts().map(({ foreground }) => foreground)).toEqual([true, false]);
  await task("a").run("computer.close", {});
  expect((await front("b")).refused).toBeUndefined();
});

it("says how to go on when the app takes an action only in front", async () => {
  await open();
  await task().run("computer.snapshot", {});
  tool.before = ({ tool: name }) => {
    if (name === "act") throw new ToolRefused("Only in front.", true);
  };
  const answer = await click();
  expect(answer.refused).toBe("refused");
  expect(answer.next?.[0]).toContain("front --reason");
});

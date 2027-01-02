import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ToolGone, ToolRefused, type ToolUse } from "./adapter";
import { CUA_RELEASE, CuaDriver, callFor } from "./cuaDriver";
import type { MacProgram } from "./macApps";

/** A daemon of this test's own on the socket the driver was told, answering as 0.91.1's wire does. */
type Ask = { method: string; name?: string; args?: Record<string, unknown> };
const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

const use = (pictures: string): ToolUse => ({
  task: "a",
  app: "com.example.notes",
  pictures,
  excludedApps: ["com.getinfinitary.infinitary"],
  excludedPids: [77],
});
const facts = (structuredContent: Record<string, unknown>) => ({
  ok: true,
  result: { structuredContent },
});

const BOTH_ON = { accessibility: true, screen_recording: true };

function world(
  answer: (ask: Ask) => Record<string, unknown> | undefined,
  switches: Record<string, boolean> = BOTH_ON,
) {
  const dir = scratchDir("inf-cua-");
  const started: { file: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
  const asked: Ask[] = [];
  const killed: number[] = [];
  let ends = () => {};
  let programs: MacProgram[] = [];
  const app = join(dir, "copy", CUA_RELEASE.version, CUA_RELEASE.app);
  mkdirSync(app, { recursive: true });
  const driver = new CuaDriver(dir, {
    copy: {
      fetch: () => Promise.reject(new Error("no download in a test")),
      unpack: async () => undefined,
      verify: async () => undefined,
    },
    processes: async () => programs,
    kill: (pid) => {
      killed.push(pid);
      if (pid === -500) ends();
    },
    spawn: (file, args, env) => {
      started.push({ file, args, env });
      const child = Object.assign(new EventEmitter(), {
        pid: 500,
        exitCode: null,
        signalCode: null,
      });
      ends = () => child.emit("exit", 0);
      const server = createServer((line) => {
        line.on("error", () => undefined);
        line.on("data", (chunk) => {
          const ask = JSON.parse(String(chunk)) as Ask;
          asked.push(ask);
          const said =
            ask.method === "metadata"
              ? { ok: true, result: { driver_version: CUA_RELEASE.version } }
              : ask.name === "check_permissions"
                ? facts(switches)
                : answer(ask);
          if (said) line.write(`${JSON.stringify(said)}\n`);
          else line.destroy();
        });
      });
      servers.push(server.listen(args[args.indexOf("--socket") + 1]));
      return child as unknown as ChildProcess;
    },
  });
  return {
    dir,
    driver,
    started,
    asked,
    killed,
    app,
    run: (next: MacProgram[]) => {
      programs = next;
    },
  };
}

it("starts a daemon that can reach the task's one app and leaves Infinitary out", async () => {
  const { driver, started, app, dir } = world(() => facts({}));
  const pictures = join(dir, "evidence");
  const session = await driver.start(use(pictures), new AbortController().signal);
  const [{ file, args, env } = { file: "", args: [], env: {} }] = started;
  expect(file).toBe(join(app, "Contents", "MacOS", "cua-driver"));
  const manifest = JSON.parse(
    readFileSync(args[args.indexOf("--capability-manifest") + 1] as string, "utf8"),
  );
  expect(manifest.resources).toEqual({
    apps: [{ bundle_id: "com.example.notes", launch: true }],
    desktop: { display: false },
    files: { write: [{ dir: pictures, recursive: false }] },
  });
  expect(manifest.allow.filter((tool: string) => /clipboard|screenshot|shell/.test(tool))).toEqual(
    [],
  );
  const policy = JSON.parse(readFileSync(env.CUA_DRIVER_POLICY_FILE as string, "utf8"));
  expect(policy.excluded_apps).toMatchObject({
    password_managers: true,
    exclude_bundle_ids: ["com.getinfinitary.infinitary"],
    exclude_pids: [77],
  });
  expect(env).toMatchObject({ HOME: join(dir, "home"), DO_NOT_TRACK: "1", CUA_TELEMETRY: "0" });
  await session.stop();
  await session.ended;
});

it("names the switch macOS still has off, asks the person nothing, and keeps no daemon", async () => {
  const { driver, asked, dir } = world(() => facts({}), {
    accessibility: true,
    screen_recording: false,
  });
  await expect(
    driver.start(use(join(dir, "evidence")), new AbortController().signal),
  ).rejects.toThrow("the person turns it on under Screen Recording in System Settings");
  expect(asked.at(-1)).toMatchObject({ name: "check_permissions", args: { prompt: false } });
  expect(await driver.sweep()).toBe(0);
});

it("reads the daemon's answers, and tells a refusal from an unknown outcome", async () => {
  let answer: Record<string, unknown> | undefined = facts({
    windows: [{ window_id: 7, pid: 10, title: "Note", is_on_screen: true }],
  });
  const { driver, asked, dir } = world(() => answer);
  const session = await driver.start(use(join(dir, "evidence")), new AbortController().signal);
  expect(await session.windows(10)).toEqual([
    { id: 7, pid: 10, title: "Note", onScreen: true, minimized: false },
  ]);
  const target = { pid: 10, window: 7 };
  const click = () => session.act(target, { verb: "click", ref: "g1:e2", row: "s1:2" }, false);

  answer = facts({ effect: "confirmed" });
  expect(await click()).toEqual({ effect: "done" });
  expect(asked.at(-1)).toMatchObject({
    name: "click",
    args: { pid: 10, element_token: "s1:2", delivery_mode: "background" },
  });
  answer = facts({ effect: "unverifiable", summary: "posted" });
  expect(await click()).toEqual({ effect: "unconfirmed", note: "posted" });
  answer = {
    ok: true,
    result: {
      isError: true,
      structuredContent: { code: "background_unavailable", effect: "refused" },
    },
  };
  await expect(click()).rejects.toMatchObject({ name: "ToolRefused", needsFront: true });
  // Any other refusal says the way on beside itself, as 0.91.1 publishes it.
  answer = {
    ok: true,
    result: {
      isError: true,
      structuredContent: {
        code: "operation_failed",
        effect: "none",
        status: "failed",
        refusal: { code: "operation_failed", message: "the field took no focus" },
        escalation: { recommended: "foreground", reason: "it takes keys only in front" },
      },
    },
  };
  await expect(click()).rejects.toMatchObject({ name: "ToolRefused", needsFront: true });
  // The driver's own limits refuse in a shape of their own, as 0.91.1 answers.
  answer = {
    ok: true,
    result: {
      isError: true,
      structuredContent: {
        status: "refused",
        refusal: { code: "security_prompt_protected", message: "a system prompt" },
      },
    },
  };
  await expect(click()).rejects.toThrow("macOS is asking a permission or password question");
  answer = { ok: false, error: "Unknown tool: click", exit_code: 64 };
  await expect(click()).rejects.toThrow(ToolRefused);
  // An error that does not say nothing was done: the driver's own mismatch says it in words alone.
  for (const structuredContent of [
    { effect: "unknown" },
    { code: "typed_output_mismatch", execution_state: "unknown" },
  ]) {
    answer = { ok: true, result: { isError: true, structuredContent } };
    await expect(click()).rejects.toThrow(ToolGone);
    // A read changes nothing, so its error is only an error.
    await expect(session.windows(10)).rejects.toThrow(ToolRefused);
  }
  answer = { ok: false, error: "the runtime failed", exit_code: 1 };
  await expect(click()).rejects.toThrow(ToolGone);
  // The line closed with no answer: it may have happened.
  answer = undefined;
  await expect(click()).rejects.toThrow(ToolGone);
  await session.stop();
});

it("ends a running copy nobody here started, and neither its own nor the person's", async () => {
  const { driver, killed, app, run, dir } = world(() => facts({}));
  const session = await driver.start(use(join(dir, "evidence")), new AbortController().signal);
  const ours = join(realpathSync(app), "Contents", "MacOS", "cua-driver");
  run([
    { pid: 500, parent: 1, path: ours },
    { pid: 501, parent: 500, path: ours },
    { pid: 600, parent: 1, path: ours },
    { pid: 700, parent: 1, path: "/Applications/CuaDriver.app/Contents/MacOS/cua-driver" },
  ]);
  expect(await driver.sweep()).toBe(1);
  expect(killed).toEqual([600]);
  await session.stop();
});

it("sends each action as the driver's own tool", () => {
  const target = { pid: 10, window: 7 };
  const at = { x: 1, y: 2 };
  const window = { pid: 10, window_id: 7 };
  expect(callFor(target, { verb: "click", at, button: "right" })).toEqual([
    "click",
    { ...window, x: 1, y: 2, button: "right" },
  ]);
  expect(callFor(target, { verb: "drag", at, to: { x: 3, y: 4 } })).toEqual([
    "drag",
    { ...window, from_x: 1, from_y: 2, to_x: 3, to_y: 4 },
  ]);
  expect(callFor(target, { verb: "scroll", direction: "down" })[0]).toBe("scroll");
  expect(callFor(target, { verb: "fill", ref: "g1:e1", row: "s:1", text: "hi" })).toEqual([
    "set_value",
    { pid: 10, element_token: "s:1", value: "hi" },
  ]);
  expect(callFor(target, { verb: "type", text: "hi" })).toEqual([
    "type_text",
    { ...window, text: "hi" },
  ]);
  expect(callFor(target, { verb: "press", keys: "cmd+s" })).toEqual([
    "press_key",
    { ...window, key: "s", modifiers: ["cmd"] },
  ]);
  expect(callFor(target, { verb: "menu", path: ["File", "Save"] })).toEqual([
    "invoke_menu",
    { ...window, path: ["File", "Save"] },
  ]);
});

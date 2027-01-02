import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { CUA_RELEASE, CuaDriver } from "./cuaDriver";
import { readPrograms } from "./macApps";

/**
 * Cua Driver 0.91.1's own shape: the program started runs the driver in a
 * child of its group, hands on only SIGTERM, and here the child ignores it.
 */
const LAUNCHER = `
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const args = process.argv.slice(2);
if (args[0] !== "child") {
  const child = spawn(process.execPath, [__filename, "child", ...args], { stdio: "ignore" });
  process.on("SIGTERM", () => child.kill("SIGTERM"));
  child.on("exit", () => process.exit(0));
} else {
  process.on("SIGTERM", () => {});
  writeFileSync(__dirname + "/pids", process.ppid + " " + process.pid);
  const answer = {
    ok: true,
    result: {
      driver_version: ${JSON.stringify(CUA_RELEASE.version)},
      structuredContent: { accessibility: true, screen_recording: true },
    },
  };
  require("node:net")
    .createServer((line) => {
      line.on("error", () => {});
      line.on("data", () => line.write(JSON.stringify(answer) + "\\n"));
    })
    .listen(args[args.indexOf("--socket") + 1]);
}
`;

const runs = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

it.each(["is stopped", "loses the program that runs it"])(
  "leaves no driver behind when it %s, even one that ignores being asked",
  async (how) => {
    const dir = scratchDir("inf-cua-group-");
    const program = join(dir, "copy", CUA_RELEASE.version, CUA_RELEASE.app, "Contents", "MacOS");
    mkdirSync(program, { recursive: true });
    writeFileSync(join(program, "launcher.cjs"), LAUNCHER);
    writeFileSync(
      join(program, "cua-driver"),
      `#!/bin/sh\nexec "${process.execPath}" "${join(program, "launcher.cjs")}" "$@"\n`,
    );
    chmodSync(join(program, "cua-driver"), 0o700);
    const driver = new CuaDriver(dir, {
      copy: {
        fetch: () => Promise.reject(new Error("no download in a test")),
        unpack: async () => undefined,
        verify: async () => undefined,
      },
    });
    const session = await driver.start(
      {
        task: "a",
        app: "com.example.notes",
        pictures: dir,
        excludedApps: [],
        excludedPids: [],
      },
      new AbortController().signal,
    );
    const [launcher = 0, child = 0] = readFileSync(join(program, "pids"), "utf8")
      .split(" ")
      .map(Number);
    expect(runs(child)).toBe(true);
    if (how === "is stopped") await session.stop();
    else process.kill(launcher, "SIGKILL");
    await session.ended;
    await vi.waitFor(() => expect(runs(child)).toBe(false), { timeout: 5_000 });
  },
  20_000,
);

// Needs a Mac: the answer is macOS's.
it.runIf(process.platform === "darwin")(
  "reads the file a program runs, whatever name it was started with",
  async () => {
    const names = ["./cua-driver", "/Applications/Notes.app/Contents/MacOS/Notes"];
    const started = names.map((argv0) =>
      spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { argv0, stdio: "ignore" }),
    );
    try {
      await Promise.all(started.map((one) => new Promise((up) => one.once("spawn", up))));
      const programs = await readPrograms();
      for (const { pid } of started)
        expect(programs.find((program) => program.pid === pid)).toEqual({
          pid,
          parent: process.pid,
          path: realpathSync(process.execPath),
        });
    } finally {
      for (const one of started) one.kill("SIGKILL");
    }
  },
  20_000,
);

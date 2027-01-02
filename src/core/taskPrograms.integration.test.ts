// biome-ignore-all lint/suspicious/noTemplateCurlyInString: systemd's own forms, written literally
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { belowTaskScore } from "../../tests/helpers/belowTaskScore";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { type CrewGroups, crewCeiling, resetCrewGroups, startCrewGroups } from "./crewGroups";
import { asTaskProgram, TASK_OOM_SCORE_ADJ } from "./taskPrograms";

// #480 (INF-11789's plan, part 1): on Linux every program the app starts for a task starts
// with a higher out-of-memory score than the app, so the kernel's killer stops it first.
const linux = process.platform === "linux";
const ownScore = () => Number(readFileSync("/proc/self/oom_score_adj", "utf8"));

describe("asTaskProgram", () => {
  beforeAll(() => {
    if (linux) belowTaskScore();
  });

  it("leaves the command alone on a Mac and on Windows", () => {
    for (const platform of ["darwin", "win32"] as const) {
      expect(asTaskProgram("pnpm", ["install", "--frozen-lockfile"], platform)).toEqual({
        file: "pnpm",
        args: ["install", "--frozen-lockfile"],
      });
    }
  });

  it.runIf(linux)("starts the program at the task score, above the app's own", () => {
    expect(ownScore()).toBeLessThan(TASK_OOM_SCORE_ADJ);
    const command = asTaskProgram("cat", ["/proc/self/oom_score_adj"]);
    const run = spawnSync(command.file, command.args, { encoding: "utf8" });
    expect(run.stdout.trim()).toBe("500");
    expect(run.status).toBe(0);
  });

  it.runIf(linux)("keeps a score that is already higher", () => {
    const command = asTaskProgram("cat", ["/proc/self/oom_score_adj"]);
    // Raising one's own score needs no privilege, so the parent here starts at 700 itself.
    const run = spawnSync(
      "/bin/sh",
      [
        "-c",
        'echo 700 > /proc/self/oom_score_adj && exec "$@"',
        "sh",
        command.file,
        ...command.args,
      ],
      { encoding: "utf8" },
    );
    expect(run.stdout.trim()).toBe("700");
  });

  it.runIf(linux)("passes the program its arguments, output and exit status word for word", () => {
    const words = ["two words", `it's "quoted"`, "$HOME", "*", ""];
    const command = asTaskProgram("/bin/sh", ["-c", 'printf "%s|" "$@"; exit 3', "sh", ...words]);
    const run = spawnSync(command.file, command.args, { encoding: "utf8" });
    expect(run.stdout).toBe(`two words|it's "quoted"|$HOME|*||`);
    expect(run.status).toBe(3);
    const missing = asTaskProgram("infinitary-no-such-program", []);
    expect(spawnSync(missing.file, missing.args, { stdio: "ignore" }).status).toBe(127);
  });

  it.runIf(linux)(
    "execs the program in place, so its pid and signals are the program's own",
    async () => {
      const command = asTaskProgram("/bin/sleep", ["30"]);
      const child = spawn(command.file, command.args, { stdio: "ignore" });
      try {
        await expect
          .poll(() => readFileSync(`/proc/${child.pid}/comm`, "utf8").trim(), { timeout: 3_000 })
          .toBe("sleep");
      } finally {
        child.kill("SIGTERM");
      }
      const signal = await new Promise((resolve) => child.on("exit", (_code, sig) => resolve(sig)));
      expect(signal).toBe("SIGTERM");
    },
  );

  // #480 (INF-11789's plan, part 2): where the groups are on, the program starts
  // through systemd-run in its task's group. A stand-in systemd-run here takes
  // and refuses options as the real one of a version does, changes a scope's
  // words where that version does (`replace_env_argv` in systemd's source), and
  // runs the rest; the VM lab proves the real scope.
  describe("in a task's group", () => {
    afterEach(() => resetCrewGroups());
    const standIn = (version: number) => {
      const dir = scratchDir("systemd-run-");
      const systemdRun = join(dir, "systemd-run");
      const script = join(dir, "systemd-run.cjs");
      writeFileSync(
        script,
        `const words = process.argv.slice(2);
const options = words.splice(0, words.indexOf("--") + 1);
const has = (option) => options.includes(option);
if (${version} < 253 && has("--property=OOMPolicy=continue")) process.exit(1);
if (${version} < 254 && has("--expand-environment=no")) process.exit(1);
const value = (name) => process.env[name] ?? "";
const expand = (word) =>
  /^\\$[^{$]/.test(word)
    ? value(word.slice(1)).split(/\\s+/).filter(Boolean)
    : [word.replace(/\\$\\$|\\$\\{([^}:]*)\\}/g, (found, name) => (found === "$$" ? "$" : value(name)))];
const [file, ...args] =
  ${version} >= 258 && !has("--expand-environment=no") ? words.flatMap(expand) : words;
const run = require("node:child_process").spawnSync(file, args, { stdio: "inherit" });
process.exit(run.status ?? 1);
`,
      );
      writeFileSync(systemdRun, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
      chmodSync(systemdRun, 0o755);
      return systemdRun;
    };
    const groupsOn = () => {
      const systemdRun = standIn(258);
      resetCrewGroups({
        kind: "on",
        crewFolder:
          "/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/infinitary.slice/infinitary-crew.slice",
        systemdRun,
        runtimeDir: "/run/user/1000",
        oomPolicy: true,
        expandOption: true,
        ...crewCeiling(16 * 1024 ** 3),
      });
      return systemdRun;
    };
    const task = { owner: "795ec4ec", label: "pnpm test" };

    /** Starts the groups against the stand-in, as the app does at startup. */
    const startedOn = (systemdRun: string): Promise<CrewGroups> => {
      const manager = "/user.slice/user-1000.slice/user@1000.service";
      const files: Record<string, string> = {
        "/proc/meminfo": "MemTotal: 16777216 kB\n",
        [`/sys/fs/cgroup${manager}/cgroup.subtree_control`]: "cpu memory pids\n",
      };
      return startCrewGroups({
        platform: "linux",
        uid: 1000,
        env: { ...process.env, PATH: `${dirname(systemdRun)}:${process.env.PATH}` },
        read: (path) => files[path],
        exists: (path) => path === systemdRun,
        run: async (file, args, env) => {
          if (file !== systemdRun) return { ok: true, out: `${manager}\n` };
          const run = spawnSync(file, args, { encoding: "utf8", env });
          return { ok: run.status === 0, out: run.stdout };
        },
      });
    };

    // Formal verification, bounded check (#4009). The rule: every program the app
    // starts for a task receives exactly the words it was given, whatever systemd
    // runs. Every word of up to 4 characters from these six, on a systemd from
    // each side of 253, 254 and 258, where what it takes or changes differs.
    it.each([
      [252, { oomPolicy: false, expandOption: false }],
      [253, { oomPolicy: true, expandOption: false }],
      [254, { oomPolicy: true, expandOption: true }],
      [257, { oomPolicy: true, expandOption: true }],
      [258, { oomPolicy: true, expandOption: true }],
    ])("gives a program its words unchanged on systemd %i", async (version, options) => {
      expect(await startedOn(standIn(version))).toMatchObject({ kind: "on", ...options });
      const words: string[] = [""];
      for (let from = 0, length = 1; length <= 4; length += 1) {
        const shorter = words.slice(from);
        from = words.length;
        for (const word of shorter) for (const next of "${}a: ") words.push(word + next);
      }
      expect(words.length).toBe(1 + 6 + 6 ** 2 + 6 ** 3 + 6 ** 4);
      words.push('x=5; echo "${x}" $$', "$HOME/bin/tool", "${x%%.*}", "$HOME");
      const print = "process.stdout.write(JSON.stringify(process.argv.slice(1)))";
      const command = asTaskProgram(process.execPath, ["-e", print, "--", ...words], "linux", task);
      expect(command.args).toContain("--scope");
      const run = spawnSync(command.file, command.args, { encoding: "utf8" });
      expect(JSON.parse(run.stdout)).toEqual(words);
    });

    it("leaves a program with no task out of the groups", () => {
      groupsOn();
      expect(asTaskProgram("git", ["status"], "linux").args).not.toContain("--user");
    });

    it.runIf(linux)(
      "passes the program its arguments, output, exit status and the task score",
      () => {
        groupsOn();
        const words = ["two words", `it's "quoted"`, "$HOME", "*", "", "--"];
        const command = asTaskProgram(
          "/bin/sh",
          ["-c", 'printf "%s|" "$@"; cat /proc/self/oom_score_adj; exit 3', "sh", ...words],
          "linux",
          task,
        );
        const run = spawnSync(command.file, command.args, { encoding: "utf8" });
        expect(run.stdout).toBe(`two words|it's "quoted"|$HOME|*||--|500\n`);
        expect(run.status).toBe(3);
      },
    );

    it.runIf(linux)(
      "gives systemd-run the person's runtime folder when the caller's environment lacks it",
      () => {
        groupsOn();
        const command = asTaskProgram(
          "/bin/sh",
          ["-c", 'printf "%s" "$XDG_RUNTIME_DIR"'],
          "linux",
          task,
        );
        const { XDG_RUNTIME_DIR: _dropped, ...rest } = process.env;
        expect(spawnSync(command.file, command.args, { encoding: "utf8", env: rest }).stdout).toBe(
          "/run/user/1000",
        );
        expect(
          spawnSync(command.file, command.args, {
            encoding: "utf8",
            env: { ...rest, XDG_RUNTIME_DIR: "/run/user/1001" },
          }).stdout,
        ).toBe("/run/user/1001");
      },
    );
  });
});

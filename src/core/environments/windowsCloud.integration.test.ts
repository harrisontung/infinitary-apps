import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import type { PassThrough, Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { awkwardWord } from "../../../tests/helpers/awkwardWords";
import { mulberry32 } from "../../../tests/helpers/generatedCalls";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { CloudStandIn, KEY } from "../../../tests/worker-environments/cloudStandIn";
import { runInside, startInside } from "../../../worker-environments/drivers/cloud/inside.ts";
import type { Provider } from "../../../worker-environments/drivers/cloud/provider.ts";
import { Ssh } from "../../../worker-environments/drivers/cloud/ssh.ts";
import { WINDOWS_RUNTIMES } from "../../../worker-environments/drivers/windows/runtimes.ts";
import type { Launcher } from "../../../worker-environments/lib/client.ts";
import { PageStarts } from "../browser/pageStarts";
import { configureGitRoute, hostEnv } from "../hostEnv";
import { windowsBash } from "../pi/windowsBash";
import { windowsJobs } from "../placed/windowsProcesses";
import { CloudConnectionStore } from "../storage/cloudConnectionStore";
import { CloudSpendingStore } from "../storage/cloudSpendingStore";
import { type AppDatabase, openInMemoryDatabase } from "../storage/db";
import { sweepLeftovers } from "../tasks/leftoverPrograms";
import { taskStopsCommand } from "../tasks/taskStops";
import { git } from "../workspace/git";
import { configureInsideCopies } from "../workspace/insideCopy";
import { makeTaskClone, syncTaskClone } from "../workspace/taskClone";
import { cloudHosts } from "./cloudDriver";
import { insidePath, PathsInText } from "./insidePaths";
import { DEFAULT_IMAGE } from "./projectBase";
import { type InsideTask, TaskEnvironments } from "./taskEnvironments";

/**
 * INF-25100's goal: "a person on a Windows computer can connect a cloud
 * sandbox provider and run crew in its sandboxes, as on a Mac or Linux". The
 * driver, its gate, Git Bash, curl, git and Git's own ssh are the real ones.
 * The provider is E2B's published requests answered here, and its one machine
 * a Linux of WSL's, which also runs a real SSH server for the two providers
 * reached that way. `INFINITARY_WINDOWS_RUNTIME` and `WORKENV_DRIVER_STATE` are
 * as `windowsLinux.integration.test.ts` says.
 */

const HERE = process.platform === "win32" && process.env.INFINITARY_WINDOWS_RUNTIME === "wsl";
const TASK = "t1";
/** A real runtime unpacks the image on the first open (docs/test-cohorts.md). */
const OPEN_MS = 8 * 60_000;
vi.setConfig({ testTimeout: 90_000, hookTimeout: OPEN_MS });

const SERVER = [
  "/usr/sbin/sshd",
  ...["-i", "-e", "-o", "UsePAM=no", "-o", "StrictModes=no", "-o", "PermitRootLogin=yes"],
];

describe.skipIf(!HERE)("a cloud sandbox from a Windows PC", () => {
  const name = `workenv-${randomUUID().replaceAll("-", "")}`;
  const guest = new URL(`${pathToFileURL(resolve("worker-environments/drivers/windows/guest"))}/`);
  const runtime = WINDOWS_RUNTIMES.wsl(
    join(process.env.WORKENV_DRIVER_STATE ?? "", "wsl"),
    hostEnv,
    guest,
  );
  let root: string;
  let launcher: Launcher;
  let standIn: CloudStandIn;
  let db: AppDatabase;
  let here: TaskEnvironments;
  let repo: string;
  let cwd: string;
  let evidence: string;
  let opened: Awaited<ReturnType<TaskEnvironments["open"]>>;
  const logged: string[] = [];

  const starts = (words: readonly string[]) => {
    const { command, args, env } = launcher(words, {});
    return { command, args, env: { ...hostEnv(), ...env } };
  };
  const inMachine = async (script: string) => {
    const said = await runtime.run(name, script);
    expect(said.code, said.stderr).toBe(0);
    return said.stdout;
  };

  /** As a crewmate's shell command starts on Windows: Git Bash runs the file that stands in for bash. */
  const begin = (command: string, folder = cwd) =>
    spawn(windowsBash() as string, [opened.enter, "-c", `{ ${command}\n} 2>&1`], {
      cwd: folder,
      detached: true,
      env: {
        ...hostEnv(),
        GIT_AUTHOR_NAME: 'Crew "one" $HOME',
        GIT_AUTHOR_EMAIL: "crew@example.test",
        GIT_COMMITTER_NAME: "Crew",
        GIT_COMMITTER_EMAIL: "crew@example.test",
      },
      windowsHide: true,
    });
  async function run(command: string, folder = cwd): Promise<string> {
    const child = begin(command, folder);
    child.stdin.end();
    const ended = new Promise((done) => child.once("close", done));
    const [out, err] = await Promise.all([text(child.stdout), text(child.stderr)]);
    expect(await ended, out + err).toBe(0);
    return out;
  }

  beforeAll(async () => {
    root = join(realpathSync.native(scratchDir("windows-cloud-")), "It's a folder");
    repo = join(root, "website");
    mkdirSync(repo, { recursive: true });
    await runtime.create({
      name,
      image: DEFAULT_IMAGE,
      os: "linux",
      arch: "amd64",
      cpus: 2,
      memoryMiB: 4096,
      network: "open",
      mounts: [],
      // Where the machine's own commands start, as a provider's do.
      env: { WORKENV_WORKSPACE: "/" },
      labels: {},
      args: [],
      script: "while :; do sleep 60; done",
    });
    await runtime.start(name);
    launcher = await runtime.opened(name);
    // `exec [-i] <name> <command>...` is the machine's; the rest is a container runtime's own work.
    standIn = new CloudStandIn((args) => {
      const words = args[0] === "exec" ? args.slice(args[1] === "-i" ? 3 : 2) : ["true"];
      return starts(words);
    });
    const address = await standIn.open(join(root, "ssh"));

    await git(repo, ["init", "--quiet", "-b", "main"]);
    writeFileSync(join(repo, "page.html"), "<p>Before</p>\n");
    await git(repo, ["add", "-A"]);
    const me = ["-c", "user.name=Crew", "-c", "user.email=crew@example.test"];
    await git(repo, [...me, "commit", "--quiet", "-m", "base"]);
    await git(repo, ["branch", "inf/task"]);
    const folder = join(root, "tasks", TASK);
    cwd = join(folder, "copy");
    evidence = join(folder, "evidence");
    mkdirSync(evidence, { recursive: true });
    await makeTaskClone({ cwd, repoDir: repo, branch: "inf/task", taskId: TASK });

    writeFileSync(join(root, "key"), "the-tasks-key\n");
    const server = createServer();
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as { port: number };
    await new Promise((done) => server.close(done));
    configureGitRoute({
      endpoint: `http://127.0.0.1:${port}`,
      helper: "/unused",
      hosts: () => ["github.com"],
      resetHosts: () => ["github.com"],
      taskKey: () => join(root, "key"),
      fetchKey: () => join(root, "key"),
      operationKey: () => ({ file: "", done: () => {} }),
    });
    db = openInMemoryDatabase();
    new CloudConnectionStore(db).add({ id: "e2b", provider: "e2b", ref: "e2b" });
    const spending = new CloudSpendingStore(db);
    const stateDir = join(root, "state");
    here = new TaskEnvironments({
      stateDir,
      scriptsDir: resolve("worker-environments"),
      owner: "this-app",
      folderOf: (taskId) => join(root, "tasks", taskId),
      runsInside: () => true,
      log: (line) => logged.push(line),
      cloud: {
        connections: () => ["e2b"],
        name: () => "E2B",
        forgets: () => "E2B",
        refusal: () => undefined,
        choose: () => "e2b",
        hosts: (connection, hooks) =>
          cloudHosts({
            provider: "e2b",
            connection,
            stateDir,
            execScript: resolve("worker-environments/drivers/cloud/exec.sh"),
            owner: "this-app",
            withKey: (call) => call(KEY),
            spending,
            refusal: () => undefined,
            leaseMinutes: () => 15,
            hooks,
            address,
            log: (line) => logged.push(line),
          }),
      },
    });
    configureInsideCopies((taskId) => here.copyInside(taskId));
    opened = await here.open({ taskId: TASK, runtime: "cloud", cwd, folders: [evidence] });
  }, OPEN_MS);

  afterAll(async () => {
    await here?.close(TASK).catch(() => {});
    here?.dispose();
    configureInsideCopies(undefined);
    configureGitRoute(undefined);
    await standIn?.close();
    db?.close();
    await runtime.remove(name);
    if (logged.length) console.error(logged.join("\n"));
  }, OPEN_MS);

  it("runs a crewmate's command there, in the working copy, with its words as they were written", async () => {
    expect(await run(`uname -s; pwd; printf '%s|' "a  b" 'C:\\x' /c/x "$GIT_AUTHOR_NAME"`)).toBe(
      `Linux\n${insidePath(cwd)}\na  b|C:\\x|/c/x|Crew "one" $HOME|`,
    );
    const long = "x".repeat(7_500);
    expect(await run(`printf %s '${long}' | wc -c`)).toMatch(/^\s*7500\s*$/);
    expect(await run("pwd", join(cwd, ".git"))).toBe(`${insidePath(cwd)}/.git\n`);
  });

  // docs/worker-environments.md, "The exec face": a command's words and variables reach it as given.
  it("gives an app command its words, values and input, and its own code", async () => {
    const rng = mulberry32(25100);
    const word = () => awkwardWord(rng);
    const inside = (await here.insideOf(TASK)) as InsideTask;
    const one = async () => {
      const values = { FIRST: word(), SECOND: word() };
      const words = Array.from({ length: 1 + Math.floor(rng() * 5) }, word);
      const said = 'printf "%s\\0" "$FIRST" "$SECOND" "$@"; cat; exit 125';
      const { child, ended } = await inside.exec(["/bin/sh", "-c", said, "me", ...words], values);
      const input = word();
      child.stdin?.end(input);
      const [out, end] = await Promise.all([text(child.stdout as Readable), ended]);
      expect(out.split("\0")).toEqual([...Object.values(values), ...words, input]);
      expect(end).toEqual({ code: 125, signal: null });
    };
    for (let turn = 0; turn < 5; turn++) await Promise.all([one(), one(), one()]);
    // Bytes that are no text, in both directions, past what any pipe holds.
    const bytes = Buffer.from(Array.from({ length: 1 << 20 }, () => Math.floor(rng() * 256)));
    const { child, ended } = await inside.exec(["cat"]);
    child.stdin?.end(bytes);
    const parts: Buffer[] = [];
    child.stdout?.on("data", (part: Buffer) => parts.push(part));
    expect(await ended).toEqual({ code: 0, signal: null });
    expect(Buffer.concat(parts).equals(bytes)).toBe(true);
  });

  it("ends a command there when its program here is ended, as an app command and as a crewmate's", async () => {
    const running = async (mark: string) =>
      (await inMachine(`grep -lz '^${mark}$' /proc/[0-9]*/cmdline 2>/dev/null | wc -l`)).trim();
    const inside = (await here.insideOf(TASK)) as InsideTask;
    const app = await inside.exec(["/bin/sh", "-c", "echo up; exec sleep 98765"]);
    await new Promise((up) => app.child.stdout?.once("data", up));
    expect(await running("98765")).not.toBe("0");
    app.child.kill();
    expect((await app.ended).failure).toBeUndefined();
    await vi.waitFor(async () => expect(await running("98765")).toBe("0"), 30_000);

    const crew = begin("echo up; sleep 87654");
    // As the app's job manager does for every shell it starts on Windows.
    const job = windowsJobs.lead(crew.pid as number) as string;
    expect(job).toBeDefined();
    await new Promise((up) => crew.stdout.once("data", up));
    expect(windowsJobs.end(crew.pid as number, job)).toBe(true);
    await vi.waitFor(async () => expect(await running("87654")).toBe("0"), 30_000);
  });

  // boat.dev and Agent37 are reached over SSH, each command by a connection of its own on Windows.
  it("runs a command over SSH with Git's own programs, and refuses a machine with another key", async () => {
    await inMachine(
      "apt-get -qq update && DEBIAN_FRONTEND=noninteractive apt-get -qq install openssh-server >/dev/null && mkdir -p /run/sshd /root/.ssh",
    );
    const server = createServer((socket) => {
      const { command, args, env } = starts(SERVER);
      const child = spawn(command, args, { env, windowsHide: true });
      child.stdin.on("error", () => {});
      socket.on("error", () => child.kill());
      socket.pipe(child.stdin);
      child.stdout.pipe(socket);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const { port } = server.address() as { port: number };
      const ssh = new Ssh(join(root, "ssh 100% keys"), hostEnv);
      await inMachine(`echo '${await ssh.publicKey()}' >/root/.ssh/authorized_keys`);
      const hostKey = await inMachine("cut -d' ' -f1,2 /etc/ssh/ssh_host_ed25519_key.pub");
      const at = (key: string) =>
        ({
          open: (machine: string, script: string) =>
            ssh.open(
              machine,
              { host: "127.0.0.1", port, user: "root", hostKey: key.trim() },
              script,
            ),
        }) as Provider;
      const words = ["it's", 'a "b"', "C:\\\\x", "%PATH%", "*", ""];
      const print = ["/bin/sh", "-c", 'printf "%s\\0" "$@"; cat; exit 255', "me", ...words];
      const command = { words: print, mark: "ab12" };
      const stream = await startInside(at(hostKey), "m1", command);
      const out = text(stream.stdout as PassThrough);
      stream.stdin.end("its input");
      expect(await stream.ended).toBe(255);
      expect((await out).split("\0")).toEqual([...words, "its input"]);
      const other = await inMachine(
        "rm -f /tmp/k; ssh-keygen -qt ed25519 -N '' -f /tmp/k; cut -d' ' -f1,2 /tmp/k.pub",
      );
      await expect(
        runInside(at(other), "m2", { words: ["touch", "/reached"], mark: "ab12" }),
      ).rejects.toMatchObject({ failure: { kind: "provider" } });
      expect(await inMachine("ls /reached 2>/dev/null || echo none")).toBe("none\n");
    } finally {
      server.close();
    }
  }, 240_000);

  /** A command as the app keeps it: its crewmate wrote it for the inside, and the app's tools read this computer's form. */
  const kept = (command: string) => new PathsInText([cwd, evidence]).here(command);

  it("starts a page the app kept, with the task's folders as they are inside", async () => {
    const starts = new PageStarts({
      folderOf: (taskId) => join(root, "tasks", taskId),
      enterOf: (taskId) => here.enterOf(taskId),
      commandInside: (taskId, command) => here.commandInside(taskId, command),
      inside: (taskId) => here.loopback(taskId),
    });
    const command = kept(
      `echo up >"${insidePath(evidence)}/a\\b.txt"; exec python3 -m http.server 8125 --bind 127.0.0.1`,
    );
    expect(command).toContain("C:/");
    const origin = "http://127.0.0.1:8125";
    const start = { command, folder: cwd, origin, withinMs: 30_000 };
    try {
      const began = await starts.run(TASK, start, { origin, host: "127.0.0.1", port: 8125 });
      expect(began.kind, JSON.stringify(began)).toBe("answered");
      expect(await run(`cat "${insidePath(evidence)}/a\\b.txt"`)).toBe("up\n");
    } finally {
      starts.stopAll();
    }
  });

  it("brings the work home as a commit, and its machine goes with its close, after its stop ran there", async () => {
    await run(
      `echo '<p>After</p>' >page.html; git commit -qam inside; echo shot >"${insidePath(evidence)}/shot.png"`,
    );
    expect(readFileSync(join(cwd, "page.html"), "utf8")).toContain("Before");
    await syncTaskClone(cwd);
    expect(await git(repo, ["log", "--format=%s by %an", "main..inf/task"])).toBe(
      'inside by Crew "one" $HOME',
    );
    const taskFolder = join(root, "tasks", TASK);
    taskStopsCommand(taskFolder, Date.now, undefined, undefined, true).add({
      label: "keep the page",
      cwd,
      command: kept(`cp page.html "${insidePath(evidence)}/stopped.html"`),
    });
    const environment = await here.closing(TASK);
    if (!environment) throw new Error("no sandbox to close");
    const { stops } = await sweepLeftovers({ taskFolder, folders: [], environment });
    expect(stops).toEqual([{ label: "keep the page", outcome: "ran" }]);
    expect(readFileSync(join(evidence, "stopped.html"), "utf8")).toBe("<p>After</p>\n");
    expect(readFileSync(join(evidence, "shot.png"), "utf8")).toBe("shot\n");
    expect(standIn.machines.size).toBe(0);
  });
});

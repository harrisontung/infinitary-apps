import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { text } from "node:stream/consumers";
import { OWN_IDENTITY } from "@shared/codeNames";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { apartExec } from "../../../tests/helpers/apartExec";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { MemoryComputer } from "../../../tests/worker-environments/memoryRuntime";
import { ContainerDriver } from "../../../worker-environments/drivers/container/driver.ts";
import { nameOf } from "../../../worker-environments/drivers/container/ledger.ts";
import { providerFailed } from "../../../worker-environments/lib/protocol.ts";
import { JoinedHome } from "../devices/joinedHome";
import { endEveryContainer } from "../environments/computerEnvironments";
import { inProcess } from "../environments/containerDriver";
import { DriverHost } from "../environments/driverHost";
import { TaskEnvironments } from "../environments/taskEnvironments";
import { configureGitRoute } from "../hostEnv";
import { git } from "../workspace/git";
import { forgetInside } from "../workspace/insideCopy";
import { syncTaskClone } from "../workspace/taskClone";
import { cleanUp } from "./cleanUp";
import { runCli } from "./cli";
import { PlacedTasks } from "./placedTasks";
import { helperWords } from "./words";
import { WorkingCopies } from "./workingCopies";

/**
 * Removing a computer while its tasks' containers hold work (docs/helper.md,
 * "Removed"). The rule, for every kind of work a container can hold and every
 * point at which its app can stop answering: a container goes only once all
 * its work is in a working copy that stays, and until then it stays, with the
 * record that names it, and the person is told where the work is. The removal
 * and git are the real ones, over a container app kept in memory, whose
 * insides are folders of their own (`apartExec`).
 */

// Integration budget (docs/test-cohorts.md): real git over a real stream, in a world for each kind of work.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/** What a command does inside, each file of that work with its text where this process may read it, and what the container then stays for. */
const WORK: Record<string, { make: string; files: Record<string, string | null>; holds?: string }> =
  {
    nothing: { make: "true", files: {} },
    "a commit and an edit": {
      make: "echo committed >work.txt; git add -A; git commit -qm work; echo edited >README.md",
      files: { "work.txt": "committed\n", "README.md": "edited\n" },
    },
    "a repository of its own": {
      make: "mkdir -p tools/kit; git -C tools/kit init -q; echo plan >tools/kit/plan.md",
      files: { "tools/kit/plan.md": "plan\n" },
      holds: "tools/kit",
    },
    "a file git cannot read": {
      make: "echo closed >closed.txt",
      files: { "closed.txt": null },
      holds: "closed.txt",
    },
    "both of these": {
      make: "mkdir -p tools/kit; git -C tools/kit init -q; echo plan >tools/kit/plan.md; echo closed >closed.txt",
      files: { "tools/kit/plan.md": "plan\n", "closed.txt": null },
      holds: "tools/kit, closed.txt",
    },
  };

const THERE = "its clone there";

/** What is no longer there of the task's clone as its computer is removed (docs/worker-environments.md, "The clone's folder is gone"). */
const GONE: Record<string, (dir: string) => string[]> = {
  [THERE]: () => [],
  "its clone's folder gone": (dir) => [dir],
  "every working copy gone": (dir) => [dirname(dir)],
};

/** What is in a container once a person took out of it all it stayed for, and worked on there. */
const TAKEN_OUT = { files: { "notes.txt": "written since\n" } };

/** What a person does in the folder a removal sent them to, each of it alone there. */
const WORKED_THERE: Record<string, string> = {
  "an edit": "echo more >>README.md",
  "a new file": "echo mine >mine.txt",
  "a commit": "echo mine >mine.txt; git add -A; git commit -qm mine",
  "a commit on a branch of its own":
    "git checkout -q -b mine; git commit -q --allow-empty -m mine; git checkout -q -",
  "saved work": "echo more >>README.md; git stash -q",
  "a staged file, taken away again": "echo mine >mine.txt; git add mine.txt; rm mine.txt",
};

const ANSWERS_ALL = Number.POSITIVE_INFINITY;

/** How a container that holds `both of these` came to stay beside the folder a person then works in. */
const LEFT = {
  "a removal asked": (one: World) => answering(one, ANSWERS_ALL).remove(),
  "no try could read yet": (one: World) => answering(one, 0).remove(),
  "stayed when its task closed": (one: World) => answering(one, ANSWERS_ALL).restart(),
  "an earlier version kept": async (one: World) => {
    await answering(one, ANSWERS_ALL).restart();
    const file = join(one.record, "environment.json");
    const { stood: _, ...kept } = JSON.parse(readFileSync(file, "utf8")) as { stood?: string };
    writeFileSync(file, JSON.stringify(kept));
  },
};

const TASK = "t1";
const PERSON = ["Crew", "crew@example.test"];
const path = process.env.PATH;
const worlds = new Map<string, World>();

type World = Awaited<ReturnType<typeof world>>;

/** A computer that runs one task in a container, whose command did `make`; `start` puts it back there, without what is `gone`. */
async function world(make: string) {
  const root = join(realpathSync(scratchDir("cleanup-containers-")), "a folder");
  const dataDir = join(root, "app-home");
  const resourcesDir = join(root, "resources");
  const scripts = join(resourcesDir, "worker-environments");
  const exec = join(scripts, "drivers/container/exec.sh");
  mkdirSync(join(scripts, "drivers/container"), { recursive: true });
  // The driver keeps its record here, by which a sweep knows the runtime was used.
  mkdirSync(join(dataDir, "environments", "docker"), { recursive: true });
  symlinkSync(resolve("worker-environments/helpers"), join(scripts, "helpers"));
  const insideOf = apartExec(exec, dataDir);
  let computer = new MemoryComputer();
  const ends: Promise<unknown>[] = [];
  /** How often the container app was asked, and after how many it stops answering. */
  const app = { asked: 0, answers: Number.POSITIVE_INFINITY, silent: false };
  const ask = async () => {
    app.silent = app.asked >= app.answers;
    if (app.silent) throw providerFailed("the container app does not answer", true);
    app.asked++;
  };
  const hostOf = (_runtime: string, scriptsDir: string) => {
    const driver = new ContainerDriver(computer.runtime("app", ask), computer.ledger());
    const host = new DriverHost({
      driver: {
        command: "/bin/sh",
        args: [join(scriptsDir, "drivers/container/exec.sh"), "docker", join(root, "ledger")],
      },
      owner: "this-app",
      connect: () => inProcess(driver),
    });
    const start = host.exec.bind(host);
    host.exec = async (...given) => {
      await ask();
      const started = await start(...given);
      ends.push(started.ended);
      return started;
    };
    return host;
  };

  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  await git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  await git(root, ["clone", "--quiet", origin, seed]);
  writeFileSync(join(seed, "README.md"), "# website\n");
  await git(seed, ["add", "-A"]);
  const [name, email] = PERSON;
  const me = ["-c", `user.name=${name}`, "-c", `user.email=${email}`];
  await git(seed, [...me, "commit", "-qm", "start"]);
  await git(seed, ["push", "--quiet", "origin", "HEAD:main"]);

  const copies = new WorkingCopies(dataDir, {
    runtimeFact: async (runtime) => ({ runtime, state: "ready" }),
  });
  const none = undefined;
  const { dir } = await copies.prepare(TASK, { origin }, none, none, none, none, none, "docker");
  const tasks = new PlacedTasks(dataDir, copies.worktreesDir);
  const { root: record, evidence } = tasks.ensure(TASK);
  tasks.writeState(TASK, { turn: 1, seq: 1, kept: 1, closed: false });
  const inApp = () =>
    new TaskEnvironments({
      stateDir: join(dataDir, "environments"),
      scriptsDir: scripts,
      owner: "this-app",
      folderOf: (taskId) => join(dataDir, "tasks", taskId),
      runsInside: () => true,
      copyInside: true,
      hostOf,
    });
  const environments = inApp();
  const task = { taskId: TASK, runtime: "docker" as const, cwd: dir, folders: [evidence] };
  const { enter } = await environments.open(task);
  await run(enter, make, dir);
  await environments.dispose();
  new JoinedHome(dataDir, () => {}).leave({ name: "MacBook Pro", reason: "removed", at: 1 }, []);

  const { id } = JSON.parse(readFileSync(join(record, "environment.json"), "utf8")) as {
    id: string;
  };
  const inside = insideOf(id, dataDir);
  const first = computer;
  const saved = `${root} as it was`;
  const all = { recursive: true, verbatimSymlinks: true, preserveTimestamps: true };
  for (const folder of [dataDir, inside]) cpSync(folder, join(saved, folder), all);

  return {
    dataDir,
    dir,
    record,
    app,
    container: nameOf(id),
    /** Where each file of the work is that stands now. */
    inContainer: (file: string) => join(insideOf(id, dir), file),
    computer: () => computer,
    remove: () => cleanUp({ dataDir, resourcesDir, background: null, hostOf }),
    /** What a start of the app here does, as once the computer joined again. */
    restart: () => endEveryContainer({ dataDir, resourcesDir, hostOf, log: () => {} }),
    /** What anything else does that asks for the task's work, such as its home. */
    look: async () => {
      const copy = await inApp().copyInside(TASK);
      if (copy) await syncTaskClone(dir, { copy });
    },
    /** The next try is another process, which remembers nothing of what came out. */
    forget: () => forgetInside(id),
    start: (gone = THERE) => {
      for (const folder of [dataDir, inside]) {
        rmSync(folder, { recursive: true, force: true });
        cpSync(join(saved, folder), folder, all);
      }
      for (const folder of GONE[gone]?.(dir) ?? []) rmSync(folder, { recursive: true });
      const closed = join(insideOf(id, dir), "closed.txt");
      if (existsSync(closed)) chmodSync(closed, 0);
      computer = new MemoryComputer();
      for (const [key, one] of first.containers) computer.containers.set(key, { ...one });
      for (const [key, one] of first.claims) computer.claims.set(key, one);
      for (const [key, one] of first.marks) computer.marks.set(key, one);
      // The next try can be another process, which remembers nothing of what came out.
      forgetInside(id);
    },
    ended: () => Promise.all(ends),
  };
}

async function run(enter: string, command: string, cwd: string): Promise<void> {
  const [name, email] = PERSON;
  const child = spawn(enter, ["-c", `{ ${command}\n} 2>&1`], {
    cwd,
    env: {
      PATH: process.env.PATH,
      GIT_AUTHOR_NAME: name,
      GIT_AUTHOR_EMAIL: email,
      GIT_COMMITTER_NAME: name,
      GIT_COMMITTER_EMAIL: email,
    },
  });
  const ended = new Promise((done) => child.once("close", done));
  const out = await text(child.stdout);
  expect(await ended, out).toBe(0);
}

beforeAll(async () => {
  const shared = realpathSync(scratchDir("cleanup-containers-bin-"));
  writeFileSync(join(shared, "docker"), "", { mode: 0o755 });
  writeFileSync(join(shared, "key"), "the-tasks-key\n");
  process.env.PATH = `${shared}:${path}`;
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  await new Promise((done) => server.close(done));
  configureGitRoute({
    endpoint: `http://127.0.0.1:${port}`,
    helper: "/unused",
    hosts: () => ["github.com"],
    resetHosts: () => ["github.com"],
    taskKey: () => join(shared, "key"),
    fetchKey: () => join(shared, "key"),
    operationKey: () => ({ file: "", done: () => {} }),
  });
  await Promise.all(
    Object.entries(WORK).map(async ([kind, { make }]) => worlds.set(kind, await world(make))),
  );
});

afterAll(async () => {
  process.env.PATH = path;
  // An exec removes its own folder once it ends, which this process has to live to see.
  await Promise.all([...worlds.values()].map((one) => one.ended()));
  configureGitRoute(undefined);
});

const textAt = (file: string, readable: boolean) =>
  !existsSync(file) ? undefined : readable ? readFileSync(file, "utf8") : null;

/** What `work status` says of `dataDir`. */
async function statusOf(dataDir: string): Promise<string> {
  const stdout = new PassThrough();
  const said = text(stdout);
  await runCli(["status"], {
    version: "0.0.0",
    place: {
      packaged: false,
      flavor: "dev",
      spelling: OWN_IDENTITY,
      dataDir,
      folderSpelling: OWN_IDENTITY,
      move: null,
      retired: false,
    },
    launcher: { executable: "/usr/bin/infinitary", args: [] },
    serviceManager: null,
    homeDir: join(dataDir, "no-home"),
    backgroundEnv: {},
    env: {},
    stdin: new PassThrough(),
    stdout,
    stopSignal: () => new Promise(() => {}),
  });
  stdout.end();
  return said;
}

/** From here the container app answers `answers` times. */
function answering(one: World, answers: number): World {
  Object.assign(one.app, { asked: 0, answers, silent: false });
  return one;
}

/** One try of the removal, with the container app answering `answers` times, and what must hold after it. */
async function tryRemoval(
  kind: string,
  answers: number,
  at: string,
  work: Omit<(typeof WORK)[string], "make"> = WORK[kind] as (typeof WORK)[string],
): Promise<void> {
  const one = worlds.get(kind) as World;
  const { files, holds } = work;
  const { dir, dataDir, app } = one;
  const result = await answering(one, answers).remove();
  const said = helperWords.cleanUpSaid(result).join("\n");
  const container = one.computer().containers.get(one.container);

  const works = Object.entries(files);
  for (const [file, held] of works)
    expect(textAt(container ? one.inContainer(file) : join(dir, file), held !== null), at).toBe(
      held,
    );
  if (container) {
    expect(readdirSync(one.record), at).toEqual(["environment.json"]);
    expect(result.kept, at).toEqual([dir]);
    expect(said, at).toContain(one.container);
    // A folder that is gone holds none of it, so nobody is sent there.
    expect(said.includes(dir), at).toBe(existsSync(dir));
  } else {
    expect(result.containers, at).toBeUndefined();
    expect(result.kept, at).toEqual(works.length ? [dir] : []);
    if (works.length) expect(said, at).toContain(`stays here, in ${dir}`);
    else if (!result.unremoved) expect(readdirSync(dataDir), at).toEqual([]);
  }
  // A removal in the background says all that to nobody, so `status` names the container after it.
  const named = helperWords.cleanUpSaid(result).filter((line) => line.includes(one.container));
  const status = await statusOf(dataDir);
  expect(status.includes(one.container), at).toBe(named.length > 0);
  for (const line of named) expect(status, at).toContain(line);
  if (app.silent) {
    // The next try asks again about one this try could not settle.
    if (container) expect(result.unremoved, at).toEqual([join(dataDir, "environments")]);
    return;
  }
  // An app that answered all it was asked leaves no try to come, and no container but one that has to stay.
  expect(result.unremoved, at).toBeUndefined();
  expect(container?.running, at).toBe(holds ? false : undefined);
  if (holds) expect(said, at).toContain(`so it stays: ${holds}.`);
}

/** Tries the removal again for every answer after which the app stops, and says how many it takes whole. */
async function cutEverywhere(kind: string, one: World, gone: string): Promise<number> {
  for (let answers = 0; ; answers++) {
    one.start(gone);
    const at = `${kind}, cut after ${answers}`;
    await tryRemoval(kind, answers, at);
    const whole = !one.app.silent;
    await tryRemoval(kind, ANSWERS_ALL, `${at}, answering`);
    // By now a folder that was gone is there again, or nothing needs it: once is enough for the rest.
    if (whole || gone === THERE) {
      await tryRemoval(kind, 0, `${at}, answering, silent`);
      await tryRemoval(kind, ANSWERS_ALL, `${at}, answering, silent, answering`);
    }
    if (whole) return answers;
  }
}

/** A person takes all out of the container that it stayed for, and works on in it. */
function takeOut(one: World): void {
  for (const held of ["tools", "closed.txt"]) rmSync(one.inContainer(held), { recursive: true });
  for (const [file, held] of Object.entries(TAKEN_OUT.files))
    writeFileSync(one.inContainer(file), held);
}

/** All a person finds in the folder `dir`: its files, what is staged, its checkout, branches and saved work. */
const seenIn = (dir: string) =>
  execFileSync(
    "/bin/sh",
    [
      "-c",
      "ls -A; cat *.*; git status --porcelain=v2 --branch; git diff --cached; git for-each-ref refs/heads; git stash list -p",
    ],
    { cwd: dir, encoding: "utf8" },
  );

/** Does `use` with every world at once, and ends only once all have, so a failure leaves none at work in the next test. */
async function inEach<T>(use: (kind: string, one: World) => Promise<T>): Promise<T[]> {
  const all = await Promise.allSettled([...worlds].map(([kind, one]) => use(kind, one)));
  return all.map((one) => {
    if (one.status === "rejected") throw one.reason;
    return one.value;
  });
}

describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a removal while a container holds work",
  () => {
    it.each(Object.keys(GONE))(
      "never deletes the container before its work stays elsewhere, wherever its app stops answering, with %s",
      async (gone) => {
        const counts = await inEach((kind, one) => cutEverywhere(kind, one, gone));
        expect(Math.min(...counts)).toBeGreaterThan(5);
      },
    );

    it("asks a container that stopped with what it holds again, wherever its app stops answering", async () => {
      const kind = "both of these";
      const one = worlds.get(kind) as World;
      for (let answers = 0, whole = false; !whole; answers++) {
        const at = `taken out, cut after ${answers}`;
        one.start();
        await tryRemoval(kind, ANSWERS_ALL, `${at}, before`);
        takeOut(one);
        // Finder's note of a folder the person only looked at is no work of theirs.
        writeFileSync(join(one.dir, ".DS_Store"), "Bud1");
        await tryRemoval(kind, answers, at, TAKEN_OUT);
        whole = !one.app.silent;
        if (!whole) await tryRemoval(kind, ANSWERS_ALL, `${at}, answering`, TAKEN_OUT);
        expect(one.computer().containers.has(one.container), at).toBe(false);
      }
      // So is one that stayed when its task closed, beside a folder nobody worked in since.
      one.start();
      await answering(one, ANSWERS_ALL).restart();
      takeOut(one);
      await tryRemoval(kind, ANSWERS_ALL, "taken out since the close", TAKEN_OUT);
      expect(one.computer().containers.has(one.container)).toBe(false);
    });

    it.each([
      ["a removal asked", "is silent", [0, ANSWERS_ALL]],
      ["no try could read yet", "is silent", [0, ANSWERS_ALL]],
      ["stayed when its task closed", "answers", [ANSWERS_ALL]],
      ["stayed when its task closed", "is silent", [0, ANSWERS_ALL]],
      ["an earlier version kept", "is silent", [0, ANSWERS_ALL]],
    ] as const)(
      "leaves a folder a person worked in since as it is, beside a container %s, whose app first %s",
      async (left, _, tries) => {
        const one = worlds.get("both of these") as World;
        for (const [did, command] of Object.entries(WORKED_THERE)) {
          one.start();
          await LEFT[left](one);
          await run("/bin/sh", command, one.dir);
          const seen = seenIn(one.dir);
          // With nothing left that keeps it, a container that is asked goes.
          takeOut(one);
          const container = () => one.computer().containers.get(one.container);
          const was = { ...container() };
          const staysAsItIs = (running: boolean) => {
            expect(seenIn(one.dir), did).toBe(seen);
            expect(container(), did).toEqual({ ...was, running });
            expect(readdirSync(one.record), did).toEqual(["environment.json"]);
          };
          const byHand = () => Object.assign(container() as object, { running: true });
          byHand();
          // A try whose app is silent does not take the folder as it is now for how it was left.
          for (const answers of tries) {
            one.forget();
            const result = await answering(one, answers).remove();
            // One that answers is stopped, whoever had started it.
            staysAsItIs(answers === 0);
            expect(result.kept, did).toEqual([one.dir]);
            const said = helperWords.cleanUpSaid(result).join("\n");
            for (const named of [one.container, one.dir]) expect(said, did).toContain(named);
          }
          // A start that reads nothing takes the folder for no other than it was either.
          await one.restart();
          byHand();
          await one.restart();
          staysAsItIs(false);
          byHand();
          await one.look().catch(() => {});
          staysAsItIs(true);
          // The person ends the container in its own app, and the folder is judged by itself.
          one.computer().containers.delete(one.container);
          const alone = await one.remove();
          expect(alone.containers, did).toBeUndefined();
          expect(alone.kept, did).toContain(one.dir);
          expect(seenIn(one.dir), did).toBe(seen);
        }
      },
    );

    it("ends nothing and removes no record while the tasks' folder cannot be listed", async () => {
      await inEach(async (kind, one) => {
        one.start();
        answering(one, ANSWERS_ALL);
        const { dataDir, dir, record } = one;
        const tasks = join(dataDir, "tasks");
        // Each record in it can still be read, by its name alone.
        chmodSync(tasks, 0o300);
        const result = await one.remove();
        chmodSync(tasks, 0o700);
        expect(one.computer().containers.has(one.container), kind).toBe(true);
        for (const left of [join(record, "environment.json"), dir, join(dataDir, "repos")])
          expect(existsSync(left), `${kind}: ${left}`).toBe(true);
        expect(result.unremoved, kind).toEqual([join(dataDir, "environments"), tasks]);
        expect(await statusOf(dataDir), kind).toContain(tasks);
        await tryRemoval(kind, ANSWERS_ALL, `${kind}, listed again`);
      });
    });
  },
);

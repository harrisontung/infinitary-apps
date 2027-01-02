import { chmodSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BatchChange } from "@shared/batches";
import { describe, expect, it, vi } from "vitest";
import { BatchHostForge } from "../../../tests/helpers/batchHost";
import { change, type Host, host, run, write } from "../../../tests/helpers/combineHost";
import { freshDatabase } from "../../../tests/helpers/database";
import { ForgeBranchMissing } from "../forge";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import { Batches } from "./batches";
import { pushBatch } from "./combine";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts/sent-ahead-of-a-start.md): real git against a bare host.
vi.setConfig({ testTimeout: 20_000 });

// Intent: INF-19449, "A batch's push and its pull request open in a few seconds … with the same
// commits, story and checks as today": the commits and pictures of the waiting changes go up while
// they wait, so a start sends the batch's branch and its pull request's words and little else.

const REPO = "repo-meter";
const AHEAD = "refs/infinitary/waiting/";
const BRANCH = "refs/heads/infinitary-batch/";

/** Where the project lives, its branches read from the bare repository itself. */
class GitHost extends BatchHostForge {
  constructor(private readonly at: Host) {
    super();
  }
  override async branchHead(branch: string): Promise<string> {
    try {
      return run(this.at.bare, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
    } catch {
      throw new ForgeBranchMissing("GitHub");
    }
  }
  override async openChange(input: { branch: string; title: string; body: string }) {
    this.batchHead = await this.branchHead(input.branch);
    return super.openChange(input);
  }
}

/** Have the host write down what each push moves and holds, then answer it with `answer`. */
function answers(at: Host, answer = ""): void {
  write(
    at.bare,
    "hooks/pre-receive",
    `#!/bin/sh
moved=$(cut -d' ' -f3)
{
  echo "$moved"
  echo sent
  for index in "$GIT_QUARANTINE_PATH"/pack/*.idx; do
    if [ -f "$index" ]; then git show-index < "$index" | cut -d' ' -f2; fi
  done
  echo end
} >> received
${answer}
`,
  );
  chmodSync(join(at.bare, "hooks", "pre-receive"), 0o755);
}

const refuses = (refs: string) =>
  `case "$moved" in *${refs}*) echo "this ref is not accepted" >&2; exit 1;; esac`;

/** Holds the first push, and none after it, until the host has a file `go`, for 10 s at most. */
const HELD = `if mkdir held 2>/dev/null; then
  tries=0
  while [ ! -f go ] && [ $tries -lt 200 ]; do sleep 0.05; tries=$((tries + 1)); done
fi`;

type Push = { refs: string[]; objects: string[] };

/** The app's own pushes, oldest first: a crewmate's push of its task's branch is no part of a start. */
function pushes(at: Host): Push[] {
  const log = join(at.bare, "received");
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .split("end\n")
    .filter(Boolean)
    .map((push) => {
      const [refs = "", objects = ""] = push.split("sent\n");
      return {
        refs: refs.split("\n").filter(Boolean),
        objects: objects.split("\n").filter(Boolean),
      };
    })
    .filter(({ refs }) => refs.some((ref) => ref.startsWith(AHEAD) || ref.startsWith(BRANCH)));
}

const TEXT = (name: string) => `export const ${name} = "${name}";\n`;

const page = (at: Host, name: string, approvedAt: number) =>
  change(at, {
    taskId: `task-${name}`,
    title: `feat(${name}): a ${name} page`,
    files: { [`src/${name}.ts`]: TEXT(name) },
    approvedAt,
  });

/** How many of `sent` held the file of the page `name`. */
function timesSent(at: Host, name: string, sent: readonly Push[]): number {
  const file = run(at.work, "rev-parse", `fm/task-${name}:src/${name}.ts`);
  return sent.filter(({ objects }) => objects.includes(file)).length;
}

const aheadRefs = (dir: string) =>
  run(dir, "for-each-ref", "--format=%(refname)", AHEAD).split("\n").filter(Boolean);

/** Work landed on the default branch by someone else. */
function lands(at: Host): void {
  run(at.work, "fetch", "--quiet", "origin");
  run(at.work, "checkout", "--quiet", "-B", "newer", "origin/main");
  write(at.work, "src/other.ts", TEXT("other"));
  run(at.work, "add", "-A");
  run(at.work, "commit", "--quiet", "-m", "feat: work landed alone");
  run(at.work, "push", "--quiet", "origin", "HEAD:refs/heads/main");
}

/** One paused project of the captain's on that host, and each picture its stories sent there. */
async function home() {
  const at = host();
  run(at.bare, "config", "receive.unpackLimit", "1");
  answers(at);
  const db = freshDatabase();
  const repos = new RepoRegistry(db, at.home);
  seedProject(db, {
    id: REPO,
    name: "meter",
    path: at.home,
    origin: at.bare,
    delivery: "queue-pr",
  });
  const forge = new GitHost(at);
  const approved = new Set<string>();
  /** The tasks whose pictures went up, in order, each once as its receipt keeps it. */
  const pictures: string[] = [];
  /** What happens as a story's pictures go up. */
  const during: {
    pictures?: () => void;
    reading?: (taskId: string) => Promise<void>;
    /** As a batch's branch is pushed. */
    push?: () => void;
  } = {};
  let clock = Date.UTC(2026, 11, 26);
  const open = () =>
    new Batches({
      repos,
      forgeFor: () => forge,
      now: () => clock,
      approved: (taskId, head) => approved.has(`${taskId} ${head}`),
      live: () => true,
      // What a change is built on, as the app reads it from the branch: nothing, here.
      unnamedBase: async ({ taskId }) => {
        await during.reading?.(taskId);
        return undefined;
      },
      story: async ({ taskId }) => {
        if (!pictures.includes(taskId)) pictures.push(taskId);
        during.pictures?.();
        return { region: `The story of ${taskId}.`, projectText: "" };
      },
      push: async (input) => {
        during.push?.();
        await pushBatch(input);
      },
      settle: () => {},
      sentBack: () => {},
      addressMoved: () => {},
      held: () => {},
      note: () => {},
      taskNote: () => {},
      rebuild: () => {},
      practice: true,
    });
  let batches = open();
  await batches.control(REPO, { control: "pause" });
  const settled = async () => {
    await batches.pass(REPO);
    await batches.fitted(REPO);
  };
  return {
    at,
    repos,
    forge,
    pictures,
    during,
    settled,
    advance: (ms: number) => {
      clock += ms;
    },
    /** A change approved while the project's turns are taken, so nothing waits for its pass. */
    joins: (change: BatchChange) => {
      approved.add(`${change.taskId} ${change.head}`);
      return batches.enqueue(REPO, change);
    },
    pause: () => batches.control(REPO, { control: "pause" }),
    press: () => batches.control(REPO, { control: "start-now" }),
    record: () => batches.record(REPO),
    approve: async (...changes: BatchChange[]) => {
      for (const one of changes) {
        approved.add(`${one.taskId} ${one.head}`);
        await batches.enqueue(REPO, one);
      }
      await settled();
    },
    withdraw: async (taskId: string) => {
      await batches.withdraw(REPO, taskId);
      await settled();
    },
    /** A change leaves and a pass follows, whatever is still being sent. */
    leaves: async (taskId: string) => {
      await batches.withdraw(REPO, taskId);
      await batches.pass(REPO);
    },
    /** Start now, and the pushes it made. */
    start: async () => {
      const before = pushes(at).length;
      expect(await batches.control(REPO, { control: "start-now" })).toBeUndefined();
      await batches.pass(REPO);
      return pushes(at).slice(before);
    },
    restart: () => {
      batches = open();
    },
    /** The files of the open batch, as the host holds its branch. */
    files: () =>
      run(at.bare, "ls-tree", "--name-only", `refs/heads/${forge.batch?.branch}`, "src/").split(
        "\n",
      ),
  };
}

const BOTH = ["src/legend.ts", "src/parser.ts", "src/report.ts", "src/title.ts"];

describe("what waits for a batch, sent ahead of its start", () => {
  it("goes up once while it waits, on no branch, and the start sends nothing but the batch's branch and words", async () => {
    const { at, ...app } = await home();
    await app.approve(page(at, "title", 1_000));
    await app.approve(page(at, "legend", 2_000));

    const ahead = pushes(at);
    expect(ahead.flatMap(({ refs }) => refs)).toEqual(ahead.map(() => aheadRefs(at.bare)[0]));
    expect([timesSent(at, "title", ahead), timesSent(at, "legend", ahead)]).toEqual([1, 1]);
    expect(run(at.bare, "for-each-ref", "--format=%(refname)", BRANCH)).toBe("");
    expect(app.pictures).toEqual(["task-title", "task-legend"]);

    app.pictures.length = 0;
    const waiting = run(at.home, "rev-parse", "refs/infinitary/practice/head");
    expect(await app.start()).toEqual([
      { refs: [`refs/heads/${app.forge.batch?.branch}`], objects: [] },
    ]);
    expect(app.forge.batchHead).toBe(waiting);
    expect(app.files()).toEqual(BOTH);
    expect(app.forge.batch?.body).toContain("The story of task-legend.");
  });

  it("sends no file again when a change ahead of others leaves and theirs are written again", async () => {
    const { at, ...app } = await home();
    await app.approve(page(at, "rows", 1_000), page(at, "title", 2_000), page(at, "legend", 3_000));
    await app.withdraw("task-rows");

    const ahead = pushes(at);
    expect(ahead.at(-1)?.objects).not.toEqual([]);
    expect([timesSent(at, "title", ahead), timesSent(at, "legend", ahead)]).toEqual([1, 1]);
    expect((await app.start()).map(({ objects }) => objects)).toEqual([[]]);
    expect(app.files()).toEqual(BOTH);
  });

  it("sends the batch's branch alone, as it was sent ahead, though the default branch just moved", async () => {
    const { at, ...app } = await home();
    await app.approve(page(at, "title", 1_000), page(at, "legend", 2_000));
    const waiting = run(at.home, "rev-parse", "refs/infinitary/practice/head");
    lands(at);

    expect(await app.start()).toEqual([
      { refs: [`refs/heads/${app.forge.batch?.branch}`], objects: [] },
    ]);
    expect(app.forge.batchHead).toBe(waiting);
    expect(app.files()).toEqual(BOTH);
  });

  it("sends no waiting change's file again after the open batch ahead of it was combined again", async () => {
    const { at, ...app } = await home();
    await app.approve(page(at, "title", 1_000), page(at, "legend", 2_000));
    await app.start();
    await app.approve(page(at, "rows", 3_000));
    const before = pushes(at).length;
    await app.withdraw("task-title");

    const since = pushes(at).slice(before);
    // The batch's branch goes alone, and the ref that keeps what was sent follows it.
    expect(since.map(({ refs }) => refs.length)).toEqual(since.map(() => 1));
    expect(since[0]?.refs[0]).toContain(BRANCH);
    expect(timesSent(at, "rows", since)).toBe(0);
    const [ref] = aheadRefs(at.bare);
    expect(run(at.bare, "ls-tree", "--name-only", ref as string, "src/").split("\n")).toEqual([
      "src/legend.ts",
      "src/parser.ts",
      "src/report.ts",
      "src/rows.ts",
    ]);
  });

  it("sends no more pictures once the project's address moves", async () => {
    const { at, repos, during, ...app } = await home();
    const get = repos.get.bind(repos);
    during.pictures = () =>
      vi.spyOn(repos, "get").mockImplementation((id) => {
        const repo = get(id);
        return repo && { ...repo, origin: "https://github.com/acme/new-meter.git" };
      });
    await app.approve(page(at, "title", 1_000), page(at, "legend", 2_000));
    expect(app.record().line.map(({ taskId }) => taskId)).toEqual(["task-title", "task-legend"]);
    expect(app.pictures).toEqual(["task-title"]);
  });

  it("goes on from what was sent before the app closed", async () => {
    const { at, ...app } = await home();
    await app.approve(page(at, "title", 1_000));
    const [ref] = aheadRefs(at.bare);
    app.restart();
    await app.approve(page(at, "legend", 2_000));
    expect(aheadRefs(at.bare)).toEqual([ref]);
    expect(timesSent(at, "title", pushes(at))).toBe(1);
    expect((await app.start()).map(({ objects }) => objects)).toEqual([[]]);
  });

  it("leaves nothing where the project lives once no change waits, and starts afresh with the next", async () => {
    const { at, ...app } = await home();
    await app.approve(page(at, "title", 1_000));
    const first = aheadRefs(at.bare);
    expect(first).toHaveLength(1);
    await app.withdraw("task-title");
    expect([aheadRefs(at.bare), aheadRefs(at.home), app.record().practiced]).toEqual([
      [],
      [],
      undefined,
    ]);

    await app.approve(page(at, "legend", 2_000));
    expect(aheadRefs(at.bare)).not.toEqual(first);
    expect((await app.start()).map(({ objects }) => objects)).toEqual([[]]);
  });

  it("leaves nothing either where the last change left while it was still being sent", async () => {
    const { at, ...app } = await home();
    const title = page(at, "title", 1_000);
    answers(at, HELD);
    const approved = app.approve(title);
    await vi.waitFor(() => expect(pushes(at)).toHaveLength(1), { timeout: 10_000 });
    await app.leaves("task-title");
    expect(app.record().line).toEqual([]);
    expect(aheadRefs(at.bare)).toEqual([]);

    write(at.bare, "go", "");
    await approved;
    await app.settled();
    expect([aheadRefs(at.bare), aheadRefs(at.home), app.record().practiced]).toEqual([
      [],
      [],
      undefined,
    ]);
  });

  it("starts a batch on a host that refuses the ref, and stops sending to it", async () => {
    const { at, ...app } = await home();
    answers(at, refuses(AHEAD));
    for (const [index, name] of ["title", "legend", "rows", "axis"].entries())
      await app.approve(page(at, name, 1_000 * (index + 1)));
    expect(pushes(at)).toHaveLength(2);

    expect((await app.start()).map(({ refs }) => refs)).toEqual([
      [`refs/heads/${app.forge.batch?.branch}`],
    ]);
    expect(app.files()).toEqual([
      "src/axis.ts",
      ...BOTH.slice(0, 3),
      "src/rows.ts",
      "src/title.ts",
    ]);
  });

  it("starts a batch in one push where the host came to refuse the ref after it was sent", async () => {
    const { at, ...app } = await home();
    await app.approve(page(at, "title", 1_000), page(at, "legend", 2_000));
    lands(at);
    answers(at, refuses(AHEAD));
    expect((await app.start()).map(({ refs }) => refs.length)).toEqual([1]);
    expect(app.files()).toEqual(BOTH);
  });
});

// Intent: INF-25886, from the captain's question why starting a batch is not instant, "whenever we
// want to start merging a batch, we just start right away": a Start now opens what the waiting
// batch's branch holds, behind no read a pass waits on and no change still being added, and one
// that takes over 10 seconds says in the log where its time went.
describe("a Start now from the waiting batch's branch", () => {
  it("opens while what a change just approved is built on is still being read, and leaves that change in line", async () => {
    const { at, during, ...app } = await home();
    await app.approve(page(at, "title", 1_000), page(at, "legend", 2_000));
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    const reading = vi.fn(() => held);
    during.reading = reading;
    await app.joins(page(at, "rows", 3_000));
    await vi.waitFor(() => expect(reading).toHaveBeenCalledWith("task-rows"));

    expect(await app.press()).toBeUndefined();
    await vi.waitFor(() => expect(app.forge.batch).toBeDefined(), { timeout: 10_000 });
    expect(app.files()).toEqual(BOTH);
    expect(app.record().line.map(({ taskId }) => taskId)).toEqual(["task-rows"]);
    answer();
    await app.settled();
  });

  it("writes each of its steps' seconds to the log once it takes over 10 seconds, and nothing before", async () => {
    const { at, ...app } = await home();
    await app.approve(page(at, "title", 1_000));
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const slow = () =>
      warned.mock.calls.map(([words]) => String(words)).filter((words) => /a start/.test(words));
    const openChange = app.forge.openChange.bind(app.forge);
    const opensIn = (ms: number) =>
      vi.spyOn(app.forge, "openChange").mockImplementationOnce((input) => {
        app.advance(ms);
        return openChange(input);
      });
    opensIn(9_900);
    await app.start();
    expect(slow()).toEqual([]);

    // Its one change left, so that batch ended and the next waits for a start of its own.
    await app.withdraw("task-title");
    await app.pause();
    await app.approve(page(at, "legend", 2_000));
    opensIn(12_000);
    await app.start();
    expect(slow()).toEqual([
      "[batches] repo-meter: a start took 12.0s: turn 0.0s, approvals 0.0s, branch 0.0s, name 0.0s, push 0.0s, open 12.0s",
    ]);
    warned.mockRestore();
  });

  it("writes the same line for a try whose push was cut, and its next try names what went before and its own push", async () => {
    const { at, during, ...app } = await home();
    await app.approve(page(at, "title", 1_000));
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const slow = () =>
      warned.mock.calls.map(([words]) => String(words)).filter((words) => /a start/.test(words));
    // Both sends of one try reach their limit, and the next goes through.
    let cuts = 2;
    during.push = () => {
      app.advance(cuts > 0 ? 6_000 : 1_000);
      if (cuts-- > 0) throw Object.assign(new Error("git push was stopped"), { killed: true });
    };
    expect(await app.press()).toBeUndefined();
    await vi.waitFor(() => expect(slow()).toHaveLength(1), { timeout: 10_000 });
    app.advance(3_000);
    await app.settled();
    expect(app.files()).toEqual(["src/parser.ts", "src/report.ts", "src/title.ts"]);
    expect(slow()).toEqual([
      "[batches] repo-meter: a start took 12.0s: turn 0.0s, approvals 0.0s, branch 0.0s, name 0.0s, push 12.0s",
      "[batches] repo-meter: a start took 16.0s: earlier tries 15.0s, push 1.0s",
    ]);
    warned.mockRestore();
  });
});

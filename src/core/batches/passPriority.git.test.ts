import { expect, it, vi } from "vitest";
import { METER_ORIGIN, REPO, setup } from "../../../tests/helpers/batchesHarness";
import { AT, change, type Host, host, run } from "../../../tests/helpers/combineHost";
import { practiceAt } from "../../../tests/helpers/practiceAt";
import { type CombineInput, combine, pushAhead, pushBatch } from "./combine";

// Intent: the ask this file came with. On a busy Mac a fetch of a real pass ran below the UI and
// was held back past its 30-second limit with a second of work done, so the pass lost its work.
// So a real pass reaches the project's place at a program's usual priority, and so does a practice
// run while a batch that came due waits for its tries. Any other practice run stays below the UI,
// as does all git that has no time limit.

/** Each git the app started: its arguments, and whether below the UI. */
const { started, BELOW } = vi.hoisted(() => ({
  started: [] as { belowUi: boolean; args: string }[],
  BELOW: "/usr/bin/env",
}));

// Marks what the product runs below the UI on any system, and runs it at this run's own priority.
vi.mock("../utilityQos", () => ({
  atUtilityQos: (file: string, args: readonly string[]) => ({ file: BELOW, args: [file, ...args] }),
}));
vi.mock("../workspace/gitProcess", async (importOriginal) => {
  const real = await importOriginal<typeof import("../workspace/gitProcess")>();
  return {
    ...real,
    runGitProcess: (...call: Parameters<typeof real.runGitProcess>) => {
      started.push({ belowUi: call[0] === BELOW, args: call[1].join(" ") });
      return real.runGitProcess(...call);
    },
  };
});

// Integration budget (docs/test-cohorts/pass-priority.md): batches on real git against a bare host.
vi.setConfig({ testTimeout: 30_000 });

const REMOTE = / (fetch|ls-remote|push) /;

/** Whether each started git matching `which` ran below the UI, each answer once. */
const belowUi = (which: RegExp) => [
  ...new Set(started.filter(({ args }) => which.test(args)).map((git) => git.belowUi)),
];

const gauge = (at: Host, n: number) =>
  change(at, {
    taskId: `task-part${n}`,
    title: `feat(meter): read gauge ${n}`,
    files: { [`src/gauge${n}.ts`]: `export const gauge = ${n};\n` },
    approvedAt: 1_000 + n,
  });

it("forms a batch at the usual priority and practices the next one below the UI", async () => {
  const at = host();
  run(at.home, "config", `url.${at.bare}.insteadOf`, METER_ORIGIN);
  const home = setup(undefined, {
    path: at.home,
    rebuilding: true,
    practice: true,
    // The stand-in's clock starts in 1970, which git reads as no date.
    combine: (input) => combine({ ...input, at: AT + input.at }),
  });
  home.host.branches.set("main", run(at.bare, "rev-parse", "main"));
  started.length = 0;
  await home.approve(gauge(at, 0));
  await vi.waitFor(() => expect(home.members()).toEqual(["task-part0"]), { timeout: 20_000 });
  await home.approve(gauge(at, 1));
  await vi.waitFor(
    () => expect(belowUi(/ fetch .*task-part1:refs\/infinitary\/practice\//)).toEqual([true]),
    { timeout: 20_000 },
  );
  await home.pass();
  // What the practice run sends ahead ends here, or its git would count in the next test.
  await home.batches.fitted(REPO);

  expect(belowUi(/ fetch .*task-part0:refs\/infinitary\/batch\//)).toEqual([false]);
  expect(belowUi(/ fetch .*:refs\/infinitary\/batch\//)).toEqual([false]);
  expect(belowUi(/ fetch .*main:refs\/infinitary\/practice\//)).toEqual([true]);
  expect(belowUi(/ fetch .*:refs\/infinitary\/practice\//)).toEqual([true]);
  // The commits it writes have no time limit, so nothing cuts them for running late.
  expect(belowUi(/ (merge-tree|commit-tree) /)).toEqual([true]);
});

it("practices at the usual priority only while a due batch waits for its tries", async () => {
  const at = host();
  const line = [0, 1, 2].map((n) => gauge(at, n));
  const checking = gauge(at, 3);
  const none = undefined;
  const home = practiceAt(
    at,
    { line: line.slice(0, 1) },
    [],
    none,
    none,
    none,
    none,
    none,
    none,
    (taskId) => taskId === checking.taskId,
  );
  const practiced = async (n: number) => {
    home.set({ line: line.slice(0, n + 1) });
    started.length = 0;
    await home.run();
    return {
      base: belowUi(/ fetch .*main:refs\/infinitary\/practice\//),
      branch: belowUi(new RegExp(` fetch .*task-part${n}:refs/infinitary/practice/`)),
      noLimit: belowUi(/ (merge-tree|commit-tree) /),
    };
  };
  const below = { base: [true], branch: [true], noLimit: [true] };
  expect(await practiced(0)).toEqual(below);

  home.set({ line: line.slice(0, 2) });
  expect(await home.form(true)).toBeUndefined();
  expect(await practiced(1)).toEqual({ base: [false], branch: [false], noLimit: [true] });

  // One whose own checks still run is tried after the line, and no batch waits for it.
  await home.tryEarly(checking);
  expect(belowUi(/ fetch .*task-part3:refs\/infinitary\/practice\//)).toEqual([true]);

  const formed = await home.form(true);
  expect(formed?.members.map(({ taskId }) => taskId)).toEqual(["task-part0", "task-part1"]);
  expect(await practiced(2)).toEqual(below);
});

it("reads a missing branch's listing at the priority of the combine that asks", async () => {
  const at = host();
  const gone = { ...gauge(at, 0), branch: "fm/gone" };
  const input: CombineInput = {
    repoDir: at.home,
    defaultBranch: "main",
    changes: [gone],
    at: AT,
  };
  for (const [practice, below] of [
    [{}, false],
    [{ scratch: "refs/infinitary/practice/", belowUi: true }, true],
  ] as const) {
    started.length = 0;
    const { leftOut } = await combine({ ...input, ...practice });
    expect(leftOut.map(({ change: left }) => left.taskId)).toEqual(["task-part0"]);
    expect(belowUi(/ ls-remote .*fm\/gone/)).toEqual([below]);
    expect(belowUi(REMOTE)).toEqual([below]);
  }
});

it("pushes a batch at the usual priority, and what is sent ahead of one below the UI", async () => {
  const at = host();
  const head = run(at.home, "rev-parse", "HEAD");
  started.length = 0;
  await pushAhead({ repoDir: at.home, ref: "refs/infinitary/practice/ahead", commit: head });
  expect(belowUi(REMOTE)).toEqual([true]);
  started.length = 0;
  await pushBatch({ repoDir: at.home, branch: "infinitary-batch/one", head, expected: null });
  expect(belowUi(REMOTE)).toEqual([false]);
  expect(run(at.bare, "rev-parse", "infinitary-batch/one")).toBe(head);
});

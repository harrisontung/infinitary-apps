import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { acceptedValidation, type LiveValidation } from "@shared/liveValidation";
import { beforeEach, describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { underSignal } from "../session/requestLimit";
import { recordValidation } from "../tasks/liveValidation";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { readChangeReading } from "../workspace/changeReading";
import { carryPassedReview, reviewCoversHead, sameFilesOf, taskChangeReader } from "./reviewCarry";

// INF-7520's approved plan, point 6: a version whose files are the same as
// the reviewed one keeps both its code review and its accepted live proof;
// one changed byte keeps neither; an update from main with the same change
// reading keeps only the code review while the proof waits for a reviewer.
// Review INF-7550 finding 1: the reviewed tree squashed onto a moved main
// (the PR #913 mistake in docs/delivery-rigor.md) keeps neither.

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  }).trim();

const TASK = "reworded";
let repo: string;
let tasks: TaskService;
let reviewed: string;

/** A passed review and an accepted complete live proof run, both at `head`. */
function acceptedProofAt(head: string): LiveValidation {
  const at = { head, deviceId: null, at: 1 };
  let state = recordValidation(
    undefined,
    {
      kind: "plan",
      previousRevision: 0,
      reason: "The chart labels change shows on the chart page.",
      scenarios: [
        {
          id: "bar-labels",
          source: "Label the chart's bars",
          importance: "required",
          action: "Open the chart page",
          expected: "Each bar shows its value",
          adverse: "A bar has no label",
          environment: "The app with a sample chart",
          signal: "A picture of the labeled bars",
          boundary: "The chart page",
        },
      ],
    },
    at,
  );
  state = recordValidation(
    state,
    {
      kind: "run",
      id: "run-1",
      head,
      scenarioRevision: state.scenarioRevision,
      completion: "complete",
      verdict: "go",
      reason: "Every bar showed its value.",
      observations: [
        {
          scenario: "bar-labels",
          result: "pass",
          live: true,
          actual: "Each of the five bars showed its value.",
          evidence: ["labels"],
          standIns: [],
          unproven: [],
          attempted: [],
        },
      ],
      evidence: [
        {
          id: "labels",
          description: "The chart page with labeled bars",
          file: "labels.png",
          digest: "c".repeat(64),
          bytes: 1,
        },
      ],
    },
    at,
  );
  const revision = state.runs.at(-1)?.revision ?? 0;
  return recordValidation(
    state,
    {
      kind: "review",
      head,
      revision,
      code: "clear",
      coverage: "complete",
      coverageReason: "The run covers the one scenario.",
      effects: [],
      omitted: [],
      verdict: "go",
      reason: "The picture shows every bar labeled.",
    },
    {
      ...at,
      reviewer: "reviewer",
      assignment: { head, revision, scenarioRevision: state.scenarioRevision, effects: [] },
    },
  );
}

async function offer(head: string) {
  const record = tasks.get(TASK);
  if (!record) throw new Error("the task is seeded");
  const covered = await carryPassedReview({ tasks, taskId: TASK, record, repoDir: repo, head });
  const delivery = tasks.get(TASK)?.delivery;
  return {
    covered,
    delivery,
    proof: acceptedValidation(delivery?.liveValidation, head, sameFilesOf(delivery)),
  };
}

beforeEach(async () => {
  repo = scratchDir("review-carry-");
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "chart.ts"), "export const labels = false;\nexport const bars = 5;\n");
  writeFileSync(join(repo, "readme.md"), "Chart\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "chore: start the chart");
  git(repo, "checkout", "-q", "-b", "task");
  writeFileSync(join(repo, "chart.ts"), "export const labels = true;\nexport const bars = 5;\n");
  git(repo, "commit", "-q", "-am", "feat(chart): label the bars");
  reviewed = git(repo, "rev-parse", "HEAD");
  tasks = new TaskService({ db: freshDatabase(), strict: true });
  seedTask(tasks, { id: TASK, title: "Label the chart's bars", status: "idle", repoDir: repo });
  seedDelivery(tasks, TASK, {
    reviewVerdict: "pass",
    reviewSha: reviewed,
    reviewChange: (await readChangeReading(repo, reviewed)) ?? undefined,
    liveValidation: acceptedProofAt(reviewed),
  });
});

describe("a version offered after a passed review and accepted proof", () => {
  it("keeps both when only its commit subject changed", async () => {
    git(repo, "commit", "-q", "--amend", "-m", "fix(chart): label the bars");
    const reworded = git(repo, "rev-parse", "HEAD");
    expect(reworded).not.toBe(reviewed);

    const { covered, delivery, proof } = await offer(reworded);

    expect(covered).toBe(true);
    expect(reviewCoversHead(delivery, reworded)).toBe(true);
    expect(delivery?.versionTrees?.[reworded]).toBe(git(repo, "rev-parse", `${reviewed}^{tree}`));
    expect(proof).toMatchObject({ ready: true, reason: "The picture shows every bar labeled." });
  });

  it("keeps neither when one byte of its files changed", async () => {
    writeFileSync(join(repo, "chart.ts"), "export const labels = true;\nexport const bars = 6;\n");
    git(repo, "commit", "-q", "--amend", "-am", "feat(chart): label the bars");
    const edited = git(repo, "rev-parse", "HEAD");

    const { covered, delivery, proof } = await offer(edited);

    expect(covered).toBe(false);
    expect(reviewCoversHead(delivery, edited)).toBe(false);
    expect(proof.ready).toBe(false);
    expect(proof.missing).toBe(
      "The latest run is at another version and no review at this version judged it; the crewmate runs the scenarios again, or the reviewer reviews that the earlier run still reaches this version.",
    );
  });

  it("keeps neither when the reviewed files are squashed onto a moved main with a soft reset", async () => {
    git(repo, "checkout", "-q", "main");
    writeFileSync(join(repo, "readme.md"), "Chart\n\nA bar chart of the week.\n");
    git(repo, "commit", "-q", "-am", "docs: describe the chart");
    git(repo, "checkout", "-q", "task");
    git(repo, "reset", "-q", "--soft", "main");
    git(repo, "commit", "-q", "-m", "feat(chart): label the bars");
    const squashed = git(repo, "rev-parse", "HEAD");
    expect(git(repo, "rev-parse", `${squashed}^{tree}`)).toBe(
      git(repo, "rev-parse", `${reviewed}^{tree}`),
    );

    const { covered, delivery, proof } = await offer(squashed);

    expect(covered).toBe(false);
    expect(reviewCoversHead(delivery, squashed)).toBe(false);
    expect(proof.ready).toBe(false);
  });

  it("keeps only the code review after an update from main, and the proof waits for a review", async () => {
    git(repo, "checkout", "-q", "main");
    writeFileSync(join(repo, "readme.md"), "Chart\n\nA bar chart of the week.\n");
    git(repo, "commit", "-q", "-am", "docs: describe the chart");
    git(repo, "checkout", "-q", "task");
    git(repo, "rebase", "-q", "main");
    const updated = git(repo, "rev-parse", "HEAD");
    expect(await readChangeReading(repo, updated)).toBe(await readChangeReading(repo, reviewed));

    const { covered, delivery, proof } = await offer(updated);

    expect(covered).toBe(true);
    expect(reviewCoversHead(delivery, updated)).toBe(true);
    expect(proof.ready).toBe(false);
    expect(proof.missing).toBe(
      "The latest run is at another version and no review at this version judged it; the crewmate runs the scenarios again, or the reviewer reviews that the earlier run still reaches this version.",
    );
  });

  // A version only the computer that runs the task holds is read there. A read the home gave up
  // on says nothing of the version: a review start that took it for one would start a second review.
  it("is read on the computer holding it, and not once the home gave up on the request", async () => {
    const unpushed = "b".repeat(40);
    const asked: string[] = [];
    const reading = tasks.get(TASK)?.delivery?.reviewChange;
    const gaveUp = new Error("the home gave up");
    const carry = (whileAsked?: () => never) => {
      const record = tasks.get(TASK);
      if (!record) throw new Error("the task is seeded");
      const placed = { ...record, deviceId: "laptop" };
      const read = taskChangeReader(
        {
          repos: { get: () => undefined },
          machines: {
            revision: async (_machine, _task, headSha = "") => {
              asked.push(headSha);
              whileAsked?.();
              return { headSha, changeReading: reading };
            },
          },
        },
        placed,
      );
      return carryPassedReview({
        ...{ tasks, taskId: TASK, record: placed, repoDir: repo, head: unpushed },
        read,
      });
    };

    await expect(underSignal(AbortSignal.abort(gaveUp), () => carry())).rejects.toThrow(gaveUp);
    expect(asked).toEqual([]);

    // That computer stops answering, and the home gives up while it is asked once more.
    const request = new AbortController();
    const cutOff = () =>
      carry(() => {
        if (asked.length === 2) request.abort(gaveUp);
        throw new Error("the other computer did not answer");
      });
    await expect(underSignal(request.signal, cutOff)).rejects.toThrow(gaveUp);

    expect(await carry()).toBe(true);
    expect(asked).toEqual([unpushed, unpushed, unpushed]);
  });
});

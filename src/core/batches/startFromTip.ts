import type { BatchChange, BatchPushing, BatchRecord } from "@shared/batches";
import type { RepoView } from "@shared/repos";
import type { Forge } from "../forge";
import { gitAtUsualPriority } from "../workspace/git";
import type { Combined } from "./combine";
import { failedRead } from "./failedRead";
import { withOwnBranch } from "./leftovers";
import { declarationsOf } from "./line";
import type { BatchPractice } from "./practice";
import { type PushOwner, pushingOf, sendPush, withoutPushing } from "./pushing";
import { stackReady } from "./stackPractice";
import { type Phases, turnRead } from "./turns";
import type { UnnamedBases } from "./unnamedBases";

/** How a turn that put a batch on its branch goes on. */
export type PushedHow = {
  /** Whether the combine left a change waiting on purpose (`recombine`'s `holdBack`). */
  heldBack?: (change: BatchChange) => boolean;
  /** The turn ends with its pull request open, and a pass goes on from there. */
  opensOnly?: boolean;
};

/** What a start reaches of `Batches`, the record's owner. */
export type StartOwner = PushOwner & {
  unnamedBases: Pick<UnnamedBases, "judge">;
  practice: Pick<BatchPractice, "start">;
  /** The branch a new batch goes up on, under the project's own name where it has one. */
  newBranch: (repo: RepoView, name?: string) => string;
  /** Records the batch whose branch is up and opens its pull request, and nothing after that. */
  opensBatch: (
    repo: RepoView,
    record: BatchRecord,
    result: Combined,
    push: BatchPushing,
    forge: Forge,
  ) => Promise<BatchRecord>;
  /** Asks the pass that goes on from the open pull request. */
  goesOn: (repoId: string) => void;
};

/**
 * The next batch for a Start now, opened from the waiting batch's tip (`startOnTip`) in
 * the turn of the write it is, ahead of passes and jobs: each approval is read from the record,
 * the branch goes up alone and its pull request opens. Everything after that is a pass's. The
 * record as it was when the tip holds nothing to open, or the line holds a declared fix, whose
 * batch the combine makes.
 */
export async function startFromTip(
  owner: StartOwner,
  repo: RepoView,
  given: BatchRecord,
  phases: Phases,
): Promise<BatchRecord> {
  const { options } = owner;
  if (!options.practice || given.open || given.pushing) return given;
  const reading = options.approvalsRead?.();
  if (reading) await turnRead(() => reading);
  let record = owner.withCurrentApprovals(repo, owner.record(repo.id));
  record = owner.save(repo.id, record);
  if (record.line.some((change) => declarationsOf(record, change).length > 0)) return record;
  record = await gitAtUsualPriority(() => owner.unnamedBases.judge(repo, record));
  phases.lap("approvals");
  // Where git fails on that branch, a start combines the line instead, as with no branch kept.
  const result = await gitAtUsualPriority(() => owner.practice.start(repo)).catch(
    (caught: unknown) => {
      console.warn("[batches] starting from the waiting batch's branch:", failedRead(caught));
      return undefined;
    },
  );
  phases.lap("branch");
  if (!result || !(await stackReady(options, repo, result.members))) return record;
  const name = await turnRead(async () => options.batchName?.(repo, result.base));
  phases.lap("name");
  if (!owner.stillAt(repo)) return owner.record(repo.id);
  const pushing = pushingOf(result, {
    branch: owner.newBranch(repo, name?.()),
    origin: repo.origin ?? null,
    expected: null,
    at: options.now(),
  });
  record = owner.save(repo.id, withOwnBranch({ ...owner.record(repo.id), pushing }, pushing));
  const forge = options.forgeFor(repo);
  await sendPush(owner, repo, forge, pushing, 2).finally(() => phases.lap("push"));
  if (!owner.stillAt(repo)) return owner.record(repo.id);
  record = await owner
    .opensBatch(repo, withoutPushing(record), result, pushing, forge)
    .finally(() => phases.lap("open"));
  owner.goesOn(repo.id);
  return record;
}

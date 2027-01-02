import type { BatchChange, BatchRecord } from "@shared/batches";
import type { RepoView } from "@shared/repos";
import { resolvedWorkBranch } from "@shared/workingBranch";
import type { BatchesOptions } from "./batches";
import { type Combined, contains } from "./combine";
import { goesBehind } from "./lineBehind";
import { fetchedDefault } from "./stackReplay";
import { keptTip, named, tipHead, type WaitingTip } from "./tip";

/** Where a try beside the batch's own combine keeps what it fetches (`CombineInput.scratch`). */
export const PRACTICE_REFS = "refs/infinitary/practice/";
/** The default branch as the last run fetched it. */
export const PRACTICE_BASE_REF = `${PRACTICE_REFS}base`;

/** The branch a project's work goes into now: its setting, or else the host's default. */
export const branchInto = (
  { forgeFor }: Pick<BatchesOptions, "forgeFor">,
  repo: RepoView,
): Promise<string> => resolvedWorkBranch(repo.workingBranch, () => forgeFor(repo).defaultBranch());

/** What git said of the plan's target, read again only once the target or the run is new. */
export type Ground = {
  target: string;
  defaultBranch: string;
  main: string;
  onto: string;
  /** Whether each branch a stacked change stands on is still where the record has it. */
  refsCurrent: boolean;
  /** The forms from the tip when it was read (`State.formed`): each reads the branch anew. */
  formed: number;
};

/** What a start reads of `BatchPractice`, the tip's owner. */
type TipOwner<Plan, State> = {
  plan: () => Plan | undefined;
  state: () => State;
  /** The tip standing on `ground` with only what still stands; undefined when it moved meanwhile. */
  stand: (plan: Plan, ground: Ground) => Promise<WaitingTip | undefined>;
  /** Why the last try of a change left it out, where that still holds. */
  left: (
    state: State,
    plan: Plan,
    ground: Ground,
    change: BatchChange,
  ) => Combined["leftOut"][number] | undefined;
  /** The batch goes now, so none waits for the tries. */
  started: () => void;
};

/**
 * The next batch for a start, in the write's turn it takes: what the tip holds now, at the
 * commits sent ahead already, with no change tried, no branch fetched and no question to git for
 * each change. A change not tried yet is still being added and waits for the next batch; one a
 * try refused is left out with that try's reason. Only a change that left, moved or was reworded,
 * or an earlier batch beneath the tip, has the tip written again first, as a start during such a
 * write also does here: what the run beside it was writing is then dropped (`BatchPractice.stand`).
 * Undefined while the tip holds nothing, or where `into`, the branch work goes into, was never
 * fetched, as right after a project's branch changed: a start then fetches it and tries the line
 * itself (`BatchPractice.form`).
 */
export async function startOnTip<
  Plan extends {
    record: BatchRecord;
    open: unknown;
    target: string;
    line: readonly BatchChange[];
    waiting: ReadonlyMap<string, { change: BatchChange; key: string }>;
  },
  State extends { tip?: WaitingTip; formed: number; refsCurrent?: boolean },
>(repo: RepoView, into: string, owner: TipOwner<Plan, State>): Promise<Combined | undefined> {
  for (;;) {
    const plan = owner.plan();
    if (!plan?.line.length || plan.open) return undefined;
    const state = owner.state();
    const { formed } = state;
    const tip = state.tip ?? (await keptTip(repo.path));
    const main = await fetchedDefault(repo.path, into, repo.origin ?? undefined);
    if (!tip?.members.length || !main) return undefined;
    const ground: Ground = {
      target: plan.target,
      defaultBranch: into,
      main,
      // A pull request adds what is past the place it leaves that branch, however far the branch
      // moved on, so the tip needs no newer version beneath it than one the branch holds.
      onto: (await contains(repo.path, main, tip.onto)) ? tip.onto : main,
      refsCurrent: state.refsCurrent ?? true,
      formed,
    };
    const on = await owner.stand(plan, ground);
    // Read again at the last moment: an approval can end, or the run beside move the tip, while
    // git answers.
    const now = on && owner.plan();
    if (!now || !on.members.every((m) => now.waiting.get(m.member.taskId)?.key === m.key)) continue;
    if (!on.members.length) return undefined;
    const waits = new Set<string>();
    const leftOut: Combined["leftOut"] = [];
    for (const change of now.line) {
      if (on.members.some(({ member }) => member.taskId === change.taskId)) continue;
      const left = owner.left(state, now, ground, change);
      const parent = goesBehind(change, now.record.line);
      if (left && (left.clash || parent === undefined || !waits.has(parent)))
        leftOut.push({ ...left, change });
      else waits.add(change.taskId);
    }
    // A run beside this turn reads the branch anew, or it would put the tip back where it was.
    state.formed += 1;
    owner.started();
    return { base: on.onto, head: tipHead(on), members: named(on, now.waiting), leftOut };
  }
}

import { createHash } from "node:crypto";
import { requestAbort, throwIfGivenUp } from "../session/requestLimit";
import { nearestAncestor } from "./ancestry";
import { generatedPaths, git, NO_LAZY_FETCH } from "./git";
import { OLDER_SEEDED_REF, SEEDED_REF } from "./workspaceRefs";

/**
 * The ref a review diff is measured from: the default branch read in place
 * of `origin`'s when one is named (`routedReviewBase`), else the branch work
 * goes into - the project's working branch when set, else the default
 * branch - as `origin` has it, else the local one.
 */
export async function reviewDiffBase(
  repoDir: string,
  defaultBranch?: string,
  workingBranch?: string | null,
): Promise<string> {
  if (defaultBranch) return defaultBranch;
  const name = workingBranch?.trim() || (await defaultBranchName(repoDir));
  const remote = `refs/remotes/origin/${name}`;
  return (await resolveCommit(repoDir, remote)) ? remote : `refs/heads/${name}`;
}

/**
 * The commit the home sent a computer that runs work, by its ref, where a
 * commit there is measured from it; undefined where the repository's own
 * branch (`reviewDiffBase`) serves. A task with no project starts at that
 * commit, and that computer's own default workspace, made there with a first
 * commit of its own, may share no history with it (#3354) or stand behind it.
 * Tasks of a local project that go into different branches move the one ref
 * between them, so where the own branch meets the commit later, that serves.
 */
export async function seededReviewBase(
  repoDir: string,
  headSha: string,
): Promise<string | undefined> {
  const forkFrom = (ref: string) =>
    git(repoDir, ["merge-base", ref, headSha], { env: NO_LAZY_FETCH }).catch(() => null);
  for (const ref of [SEEDED_REF, OLDER_SEEDED_REF]) {
    const fork = await forkFrom(ref);
    if (!fork) continue;
    const own = await forkFrom(await reviewDiffBase(repoDir));
    return own && (await isAncestor(repoDir, fork, own)) ? undefined : ref;
  }
  return undefined;
}

/** Where a change reading is measured from (`readChangeReading`). */
export type ChangeReadingBase = {
  /** The default branch read in place of `origin`'s (`routedReviewBase`). */
  defaultBranch?: string;
  /** The project's working branch, read in place of the default branch when set. */
  workingBranch?: string | null;
  /**
   * Recorded batch and practice versions the task's versions may be built
   * on (`readingBatchBases`): the nearest one the commit builds on is its
   * base, unless the default branch already carries it.
   */
  batchBases?: readonly string[];
  /**
   * Brings the default branch up to date from where the project lives. Run
   * only when its last-read tip is part of the commit, the one case where
   * newer commits of it could be counted as the change's own.
   */
  refresh?: () => Promise<void>;
};

/**
 * The change reading (INF-148, the captain's words: a passed review should
 * not start over only because main moved). The diff of the commit from its
 * own base - the nearest recorded batch or practice version it was rebuilt
 * on, else where it meets the default branch - with one line of context,
 * hunk positions and blob ids removed, and spaces kept exact. A line moved
 * beside the same neighbors still counts as the same change; an edit right
 * next to the change asks for a fresh review. Files the base's
 * `.gitattributes` marks `linguist-generated` are left out, their sources
 * kept, so a regenerated file alone never asks for one (INF-8988): the
 * base's marks, never the commit's own, which the reading itself counts.
 * Null when it cannot be read, the commit not being here included
 * (`resolveCommit`). It stops, and throws, once the home gives up on the
 * crewmate request it is read for. Spawned through `git()`, which uses
 * hostEnv.
 */
export async function readChangeReading(
  repoDir: string,
  headSha: string,
  from: ChangeReadingBase = {},
): Promise<string | null> {
  const stop = requestAbort();
  if (!(await resolveCommit(repoDir, headSha, stop))) return unreadable();
  let base: string;
  try {
    base = await changeReadingBase(repoDir, headSha, from);
  } catch {
    return unreadable();
  }
  const options = [
    "--ignore-submodules=none",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
  ];
  let diff: string;
  let generated: Set<string>;
  try {
    const files = (
      await git(repoDir, ["diff", "--name-only", "-z", ...options, base, headSha], {
        trim: false,
        ...stop,
      })
    )
      .split("\0")
      .filter(Boolean);
    generated = await generatedPaths(repoDir, base, files, stop);
    diff = await git(
      repoDir,
      [
        "diff",
        "-U1",
        ...options,
        "--binary",
        "--diff-algorithm=myers",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        base,
        headSha,
        // Pathspecs read every name literally, whatever characters it holds.
        ...(generated.size
          ? ["--", ":(top)", ...[...generated].map((file) => `:(top,literal,exclude)${file}`)]
          : []),
      ],
      { trim: false, ...stop },
    );
  } catch {
    return unreadable();
  }
  return createHash("sha256").update(normalizeChangeDiff(diff)).digest("hex");
}

/**
 * The git tree id of a commit (INF-7520): the same id for two commits means
 * the same files, whatever their messages or history. Null when the commit
 * is not here. It is read from the commit itself, which a clone that leaves
 * out trees holds too, and stops as `readChangeReading` does.
 */
export async function readFilesTree(repoDir: string, headSha: string): Promise<string | null> {
  const tree = await git(
    repoDir,
    ["log", "--no-walk", "--no-show-signature", "--format=%T", headSha, "--"],
    { env: NO_LAZY_FETCH, ...requestAbort() },
  ).catch(unreadable);
  return tree || null;
}

/**
 * What a version that could not be read answers: nothing. One whose read the
 * home gave up on throws instead, so that nobody takes it for a version this
 * folder lacks and carries on.
 */
export function unreadable(): null {
  throwIfGivenUp();
  return null;
}

/**
 * The commit a reading measures from (`readChangeReading`): the nearest
 * recorded batch version the commit builds on, unless the default branch's
 * fork point already holds it; otherwise that fork point. The fork point is
 * read again after a refresh when the last-read tip is itself part of the
 * commit: the default branch only moves forward, so only then can it hold
 * newer commits the commit also holds.
 */
export async function changeReadingBase(
  repoDir: string,
  headSha: string,
  from: ChangeReadingBase,
): Promise<string> {
  const ref = await reviewDiffBase(repoDir, from.defaultBranch, from.workingBranch);
  const forkOf = () => git(repoDir, ["merge-base", ref, headSha], { env: NO_LAZY_FETCH });
  let fork = await forkOf();
  if (from.refresh && fork === (await resolveCommit(repoDir, ref))) {
    // A refresh that fails leaves the branch as last read.
    await from.refresh().catch(() => undefined);
    fork = await forkOf();
  }
  const batch = await nearestAncestor(repoDir, headSha, from.batchBases ?? []);
  return batch && !(await isAncestor(repoDir, batch, fork)) ? batch : fork;
}

/** Drop blob-id lines and reduce each hunk header to `@@`, leaving every other byte. */
export function normalizeChangeDiff(diff: string): string {
  return diff
    .split("\n")
    .filter((line) => !/^index [0-9a-f]+\.\.[0-9a-f]+/.test(line))
    .map((line) => (line.startsWith("@@ ") ? "@@" : line))
    .join("\n");
}

/**
 * The branch a new task starts from: `origin`'s declared default when git
 * knows it, else `main` or `master` where either exists, else whatever the
 * repository has checked out.
 */
export async function defaultBranchName(repo: string): Promise<string> {
  try {
    const head = await git(repo, [
      "symbolic-ref",
      "--quiet",
      "--short",
      "refs/remotes/origin/HEAD",
    ]);
    if (head.startsWith("origin/")) return head.slice("origin/".length);
  } catch {
    // origin/HEAD is only set by a clone; many repositories never have it.
  }
  for (const name of ["main", "master"]) {
    if (
      (await resolveCommit(repo, `refs/remotes/origin/${name}`)) ||
      (await resolveCommit(repo, `refs/heads/${name}`))
    ) {
      return name;
    }
  }
  try {
    return await git(repo, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  } catch {
    return "main";
  }
}

/**
 * The commit `ref` names, or null when it is not here. A partial clone says
 * so at once, as any other clone does: git would otherwise ask the remote for
 * the commit, and for one the remote lacks as well, such as another
 * computer's unpushed work, then read through every pack for minutes
 * (INF-25231). A caller that needs a commit from where the project lives
 * fetches it.
 */
export async function resolveCommit(
  repo: string,
  ref: string,
  stop: { signal?: AbortSignal } = {},
): Promise<string | null> {
  try {
    return (
      (await git(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
        env: NO_LAZY_FETCH,
        ...stop,
      })) || null
    );
  } catch {
    return null;
  }
}

/** Whether `descendant` builds on `ancestor`; false when either is not here, read as `resolveCommit` reads. */
export async function isAncestor(
  repo: string,
  ancestor: string,
  descendant: string,
): Promise<boolean> {
  try {
    await git(repo, ["merge-base", "--is-ancestor", ancestor, descendant], { env: NO_LAZY_FETCH });
    return true;
  } catch {
    return false;
  }
}

import type { BatchChange } from "@shared/batches";
import type { RepoView } from "@shared/repos";
import { TaskGraph } from "../tasks/taskGraph";
import type { TaskService } from "../tasks/taskService";
import { reviewDiffBase } from "../workspace/changeReading";
import { git } from "../workspace/git";
import { approvedToMerge, changeHolding } from "./baseFollow";

/** The commits kept in memory are read again past this many versions, far past any one line. */
const VERSIONS_KEPT = 1_000;

/**
 * What each waiting change's branch holds of other tasks' work as that work counts now
 * (docs/forge.md, "What a waiting change is built on"): an approval or a new version of another
 * task changes the answer of the changes that hold it and of no other. A version's own commits
 * never change, so git reads those of every version not read before in one process, and nothing
 * after that.
 */
export class WorkUnder {
  /** The commits under each version that the branch work goes into did not hold (`keyOf`). */
  private readonly commits = new Map<string, readonly string[]>();

  /** A version and the project's branch: once that changed, the same version holds other work. */
  private keyOf({ workingBranch }: RepoView, head: string): string {
    return `${workingBranch?.trim() ?? ""} ${head}`;
  }

  constructor(private readonly tasks: TaskService) {}

  /** Reads the versions not read yet; undefined when git is asked nothing. */
  load(repo: RepoView, changes: readonly BatchChange[]): Promise<void> | undefined {
    const heads = [...new Set(changes.map(({ head }) => head))].filter(
      (head) => !this.commits.has(this.keyOf(repo, head)),
    );
    return heads.length ? this.readCommits(repo, heads) : undefined;
  }

  private async readCommits(repo: RepoView, heads: string[]): Promise<void> {
    const { path, workingBranch } = repo;
    const beyond = await reviewDiffBase(path, undefined, workingBranch);
    const listed = await git(path, ["rev-list", "--parents", "--ignore-missing", "--stdin"], {
      input: `${heads.join("\n")}\n^${beyond}\n`,
    });
    const parents = new Map(
      listed
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [commit = "", ...on] = line.split(" ");
          return [commit, on] as const;
        }),
    );
    if (this.commits.size > VERSIONS_KEPT) this.commits.clear();
    for (const head of heads) {
      // One this clone does not hold yet is read once it does.
      if (!parents.has(head)) continue;
      const under = new Set<string>([head]);
      for (const commit of under)
        for (const parent of parents.get(commit) ?? []) if (parents.has(parent)) under.add(parent);
      under.delete(head);
      this.commits.set(this.keyOf(repo, head), [...under]);
    }
  }

  /** What `change` holds that counts now, as one string; empty for nothing, or a version not read. */
  at(repo: RepoView, changes: readonly BatchChange[]): (change: BatchChange) => string {
    const under = (head: string) => this.commits.get(this.keyOf(repo, head)) ?? [];
    const asked = [...new Set(changes.flatMap(({ head }) => under(head)))];
    const counting = new Map<string, { taskId: string; counts: string }[]>();
    for (const { taskId, head } of this.tasks.changesAt(repo.id, asked)) {
      const change = changeHolding(this.tasks, { id: taskId, repoId: repo.id }, head);
      const task = change && approvedToMerge(this.tasks, { taskId, head, change });
      if (!task) continue;
      const approval = task.delivery?.mergeAuthorization;
      const counts = JSON.stringify([
        ...[taskId, head, change.base],
        ...[TaskGraph.mergedAt(task), approval?.after, approval?.receipt?.sha],
      ]);
      counting.set(head, [...(counting.get(head) ?? []), { taskId, counts }]);
    }
    return ({ taskId, head }) =>
      under(head)
        .flatMap((commit) => counting.get(commit) ?? [])
        .filter((other) => other.taskId !== taskId)
        .map(({ counts }) => counts)
        .toSorted()
        .join(" ");
  }
}

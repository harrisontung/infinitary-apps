import type { BatchChange, BatchRecord } from "@shared/batches";
import type { RepoView } from "@shared/repos";
import type { BatchesOptions } from "./batches";
import { failedRead } from "./failedRead";
import { declarationsOf } from "./line";
import type { BatchRebuilds } from "./rebuild";
import { turnGitRead, turnRead } from "./turns";

/** The task a change goes right behind and that task's branch, as `BatchChange` names them. */
export type UnnamedBase = Required<Pick<BatchChange, "after" | "base">>;

const keyOf = (change: BatchChange) => `${change.taskId} ${change.head}`;

/**
 * What each change in line is built on (docs/forge.md, "What a waiting change is built on"): a
 * batch's version (`BatchRebuilds.markRebuilt`), or another task's that no record names, which is
 * marked so the line and the combine treat the change as one whose record does. Git is asked once
 * for each version, as its approval puts it in line, and the record keeps that it was
 * (`BatchChange.baseRead`), so a start asks nothing. Another task's approval or new version
 * afterwards has only the changes that hold it read again. A mark stays with its version: a task
 * that closes unmerged after it is then the base that closed, whose work never goes in with the
 * change.
 */
export class UnnamedBases {
  /**
   * The versions whose branch the last read found gone or elsewhere, by project: the combine says
   * why each stays out, and the next pass reads it again.
   */
  private readonly gone = new Map<string, Set<string>>();

  constructor(
    private readonly host: {
      options: Pick<BatchesOptions, "unnamedBase" | "workUnder">;
      rebuilds: Pick<BatchRebuilds, "markRebuilt" | "unread">;
      record: (repoId: string) => BatchRecord;
      save: (repoId: string, record: BatchRecord) => BatchRecord;
      stillAt: (repo: RepoView) => boolean;
    },
  ) {}

  /** Names no base, and is no declared fix, reviewed pull request or one stacked on a branch. */
  private unnamed(record: BatchRecord, change: BatchChange): boolean {
    return (
      this.host.options.unnamedBase !== undefined &&
      change.after === undefined &&
      change.base === undefined &&
      change.fork === undefined &&
      change.heldBase === undefined &&
      declarationsOf(record, change).length === 0
    );
  }

  private unread(repoId: string, record: BatchRecord, change: BatchChange): boolean {
    return (
      change.baseRead === undefined &&
      (this.unnamed(record, change) || this.host.rebuilds.unread(repoId, record, change))
    );
  }

  /** Whether a batch may take `change` now: one not read yet waits in line for it. */
  ready(repoId: string, record: BatchRecord, change: BatchChange): boolean {
    return (
      change.baseRead !== undefined ||
      !this.unnamed(record, change) ||
      this.gone.get(repoId)?.has(keyOf(change)) === true
    );
  }

  /**
   * The record with each change that holds other work than when it was read, such as a version
   * approved since, marked as not read. Git is asked at most one question, whatever the line.
   */
  async judge(repo: RepoView, record: BatchRecord): Promise<BatchRecord> {
    const { workUnder } = this.host.options;
    if (!workUnder) return record;
    const read = record.line.filter(
      (change) => change.baseRead !== undefined && this.unnamed(record, change),
    );
    const loading = workUnder.load(repo, read);
    if (loading) await turnRead(() => loading);
    const holds = workUnder.at(repo, read);
    const moved = new Set(read.filter((change) => holds(change) !== change.baseRead).map(keyOf));
    if (!moved.size) return record;
    return this.host.save(repo.id, {
      ...record,
      line: record.line.map((change) => {
        if (!moved.has(keyOf(change))) return change;
        const { baseRead: _before, ...unread } = change;
        return unread;
      }),
    });
  }

  /**
   * The record with each change not read yet read and marked. One whose read fails stays unread,
   * in line, and is read again on the next pass; `failed` hears why. Each is saved as it is read,
   * so a pass that starts over goes on from there.
   */
  async read(
    repo: RepoView,
    given: BatchRecord,
    failed: (caught: unknown) => void = () => {},
  ): Promise<BatchRecord> {
    let record = await this.judge(repo, given);
    const unread = record.line.filter((change) => this.unread(repo.id, record, change));
    const gone = new Set<string>();
    this.gone.set(repo.id, gone);
    if (!unread.length) return record;
    record = await this.host.rebuilds.markRebuilt(repo, record, unread);
    for (const change of unread) {
      const read = this.unnamed(record, change)
        ? await this.under(repo, change).catch((caught: unknown) => {
            failed(caught);
            return undefined;
          })
        : { baseRead: "" };
      if (read === null) gone.add(keyOf(change));
      if (!read || !this.host.stillAt(repo)) continue;
      // A batch version that could not be read now is read again on the next pass.
      const { baseRead, ...base } = read;
      const whole = !this.host.rebuilds.unread(repo.id, record, change);
      if (!whole) gone.add(keyOf(change));
      record = this.host.save(repo.id, {
        ...record,
        line: record.line.map((entry) =>
          keyOf(entry) === keyOf(change)
            ? { ...entry, ...base, ...(whole ? { baseRead } : {}) }
            : entry,
        ),
      });
    }
    return record;
  }

  /**
   * `read` for a pass: one whose branch cannot be read now waits for the next, since one waiting
   * change must not hold up the open batch.
   */
  readLine(repo: RepoView, record: BatchRecord): Promise<BatchRecord> {
    return this.read(repo, record).catch((caught: unknown) => {
      console.warn("[batches] reading what the waiting changes are built on:", failedRead(caught));
      return this.host.record(repo.id);
    });
  }

  /**
   * What one change sits on, and the other work its branch held as that was read; null for a
   * branch gone or elsewhere. Work approved while git answered has it asked again.
   */
  private async under(
    repo: RepoView,
    change: BatchChange,
  ): Promise<(Partial<UnnamedBase> & { baseRead: string }) | null> {
    const { unnamedBase, workUnder } = this.host.options;
    const holds = async () => {
      const loading = workUnder?.load(repo, [change]);
      if (loading) await turnRead(() => loading);
      return workUnder?.at(repo, [change])(change) ?? "";
    };
    for (let before = await holds(); ; ) {
      const base = await turnGitRead(
        async () => unnamedBase?.(change, repo),
        () => `unnamed-base:${JSON.stringify([repo.origin, keyOf(change), before])}`,
      );
      if (base === null) return null;
      const after = await holds();
      if (base || after === before) return { ...base, baseRead: after };
      before = after;
    }
  }
}

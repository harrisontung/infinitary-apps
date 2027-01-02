import type {
  BatchAnswer,
  BatchMember,
  BatchRecord,
  BatchSendBack,
  OpenBatch,
} from "@shared/batches";
import { englishOf, type Said, wordSaid } from "@shared/i18n/said";
import type { RepoView } from "@shared/repos";
import type { BatchFailureLog } from "./failureLog";
import {
  answerHeldBatch,
  type BatchPassedRefusal,
  declareFixAnswer,
  declarePassedAnswer,
  fileRepair,
  type HeldAnswersOwner,
  withdrawFixAnswer,
} from "./heldAnswers";
import {
  type ConfirmedFix,
  type DeclaredRun,
  declaredRun,
  owesRun,
  startDeclaredTrial,
  type TrialOwner,
} from "./trial";
import type { BatchTurns, TurnKind } from "./turns";
import { BATCH_WORDS } from "./words";

export type BatchHeld = {
  repo: RepoView;
  batch: OpenBatch;
  /** Every earlier send-back of the batch's changes, oldest first. */
  sentBack: BatchSendBack[];
};

/** Held-batch answers and first notice of a hold, using the batch line's own turn and record. */
export abstract class BatchRepairs {
  protected abstract readonly turns: Pick<BatchTurns, "job">;
  protected abstract readonly failures: Pick<BatchFailureLog, "run" | "turn">;
  protected abstract readonly options: {
    note: (fact: Said) => void;
    settle: (taskIds: string[]) => void;
    held: (held: BatchHeld) => void;
  };
  protected abstract get trials(): TrialOwner;
  protected abstract get repairAnswers(): HeldAnswersOwner;
  protected abstract serial<T>(
    repoId: string,
    kind: Exclude<TurnKind, "pass">,
    run: () => Promise<T>,
    taskId?: string,
  ): Promise<T>;
  protected abstract label(repo: RepoView, open: OpenBatch): string;

  protected startRun(repoId: string, start: () => Promise<void>): void {
    void this.turns
      .job(repoId, start)
      .catch((caught: unknown) => this.failures.run(repoId, caught));
  }

  /** What the held batch does with `taskId`'s declared fix as it stands (`declaredRun`). */
  earlyRun(repoId: string, taskId: string): DeclaredRun | undefined {
    return declaredRun(this.trials, repoId, taskId);
  }

  /** Whether the held batch still owes `fix`, as confirmed, its early run (`owesRun`). */
  owesRun(repoId: string, fix: ConfirmedFix): boolean {
    return owesRun(this.trials, repoId, fix);
  }

  /**
   * A repair declares its own change the held batch's fix: approved, it joins that batch's held
   * changes alone and ends the hold; the changes waiting in line form the next batch. One already
   * waiting in line is marked now and joins on this pass; one approved later, as it goes in line
   * (`at`: its commit as declared). While the held version keeps (`keepsHeldVersion`), the fix
   * waits for the next batch instead. Refused in words when no batch is held, or not at the
   * version its task read.
   */
  async declareFix(
    repoId: string,
    taskId: string,
    at?: string,
    held?: string,
  ): Promise<string | undefined> {
    const refused = await declareFixAnswer(this.repairAnswers, repoId, taskId, at, held);
    // A pass starts a run only while none stands; one declared last takes another fix's place.
    if (!refused) this.startRun(repoId, () => startDeclaredTrial(this.trials, repoId, taskId));
    return refused;
  }

  /**
   * Withdraw a repair's own fix declaration (`batch.fix` false). If its early run
   * still sits on the batch's branch, puts the held version back there. Refused in
   * words when this task has no declared fix on the held batch.
   */
  async withdrawFix(repoId: string, taskId: string): Promise<string | undefined> {
    return withdrawFixAnswer(this.repairAnswers, repoId, taskId);
  }

  /**
   * The task repairing the project's held batch (`OpenBatch.repair`): the
   * one the first mate started with the `repairs_batch` mark, or one whose
   * batch declaration answered the hold. It stays recorded while that task
   * is open and the batch is, and the Batches panel and Settings name it.
   * Saved before this answers, so a caller can file it in one transaction
   * with the task; its turn, started here, only moves it into the record.
   * Refused in words when no batch of this project is held.
   */
  markRepair(repoId: string, taskId: string): string | undefined {
    const refused = fileRepair(this.repairAnswers, repoId, taskId);
    if (refused === undefined)
      void this.serial(repoId, "write", async () => {}).catch((caught: unknown) =>
        this.failures.turn(repoId, caught),
      );
    return refused;
  }

  /**
   * A repair judged that the held batch's version `head` passed on a rerun
   * of its failed checks: those checks are answered at that version, and the
   * batch merges once every other check passed, before any declared fix,
   * which goes to the next batch; `fix` declares the repair's own change
   * that fix in the same write, or withdraws its declared fix in the same
   * turn (`{ withdraw }`). Refused, by why, when the batch is not
   * held for its checks at that version, when that version still carries a
   * change sent back (its send-back's combine has not gone up, or the batch
   * waits for the fix declared with it), or
   * when the fix it withdraws is not declared there.
   */
  async declarePassed(
    repoId: string,
    head: string,
    /**
     * The repair's own task, when it declares its change the fix in the same answer, or
     * `{ withdraw }` naming it when it withdraws its declared fix there.
     */
    fix?: string | { withdraw: string },
    /** The task that declared it, recorded as the hold's repair (`OpenBatch.repair`). */
    by?: string,
    /** The commit `fix` had committed as it declared it (`repairSet.fixes[].boundCommit`). */
    at?: string,
  ): Promise<BatchPassedRefusal | undefined> {
    return declarePassedAnswer(this.repairAnswers, repoId, head, fix, by, at);
  }

  /**
   * A by-hand answer to a held batch, or Try again on a batch waiting on a
   * merge its host still reads as running (`mergeWait`), from Settings, the
   * Batches panel, the first mate or a repair.
   */
  async answer(
    repoId: string,
    answer: BatchAnswer,
    fix?: string | { withdraw: string },
    /** A repair's own task, when its declaration sent changes back: recorded as the hold's repair. */
    by?: string,
    at?: string,
  ): Promise<string | undefined> {
    const refused = await answerHeldBatch(this.repairAnswers, repoId, answer, fix, by, at);
    return refused === undefined || typeof refused === "string" ? refused : englishOf(refused);
  }

  /** The same answer for Settings, where a refusal fails the request with its words, in the captain's language where it has them. */
  async answerOrThrow(repoId: string, answer: BatchAnswer): Promise<{ ok: true }> {
    const refused = await answerHeldBatch(this.repairAnswers, repoId, answer);
    if (refused)
      throw new Error(
        typeof refused === "string" ? refused : (wordSaid(refused) ?? englishOf(refused)),
      );
    return { ok: true };
  }

  /** A fresh hold of failed checks: its one change's own crewmate, or the first mate once. */
  protected heldNow(repo: RepoView, record: BatchRecord): void {
    const open = record.open as OpenBatch;
    this.options.note(BATCH_WORDS.held(repo.name, this.label(repo, open), open.hold));
    if (open.members.length === 1) this.options.settle([(open.members[0] as BatchMember).taskId]);
    else
      this.options.held({
        repo,
        batch: open,
        sentBack: (record.sentBack ?? []).filter((entry) =>
          open.members.some((member) => member.taskId === entry.taskId),
        ),
      });
  }
}

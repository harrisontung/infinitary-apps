import { capWithOverflow } from "../overflow";
import { isNoSpace } from "../session/noSpace";
import type { TaskRecord } from "../storage/taskRecords";
import type { CrewCore } from "./crewCore";
import type { TaskRuntime } from "./crewRuntime";

/** SQLite's answers that pass with time: a full or failing disk, a locked or read-only file. */
const REFUSED = /^SQLITE_(FULL|IOERR|BUSY|LOCKED|READONLY|CANTOPEN|NOMEM|PROTOCOL)/;

function codeOf(caught: unknown): string {
  const code = caught instanceof Error ? (caught as { code?: unknown }).code : undefined;
  return typeof code === "string" ? code : "";
}

/** Whether the disk refused a write, of the record or of a file beside it, rather than the write being wrong. */
export function refusedWrite(caught: unknown): boolean {
  const code = codeOf(caught);
  return REFUSED.test(code) || isNoSpace(code);
}

function wordsOf(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

/** What waits for a task's record to take writes again, in the order it is tried. */
type Waiting = {
  /** `end` is a finished turn, `close` the task's own end; any other name is a step of its own. */
  what: string;
  task?: TaskRuntime;
  write: () => void;
  /** What the disk said to a finished turn, for whoever asked for what must come after it (`saveTurnEnd`). */
  refusal?: unknown;
  /** Its place in the order; a write refused again keeps it, whenever its answer comes. */
  place?: number;
};

/**
 * The writes a crewmate's record refused (docs/architecture.md, "A refused
 * write of a crewmate's record"; outside issue #2718): a full disk can refuse
 * any one of them, and the turn, start or close it belongs to must still end.
 * What was refused stays whole here and is tried again on every pass, in its
 * order, and a record left saying it runs with no crewmate behind it is ended.
 * Shares the crew's state through `CrewCore`.
 */
export class UnsavedWrites {
  private readonly waiting = new Map<string, Waiting[]>();
  private places = 0;
  /** The place of the write being tried again, which what it holds in turn takes too. */
  private trying: number | undefined;
  /** Records the pass before saw running with nothing behind them. */
  private unbacked = new Set<string>();
  /** What came for a crewmate after a finished turn that still waits, in order (`afterEnd`). */
  private readonly later = new WeakMap<TaskRuntime, Array<() => void>>();
  /** Crewmates whose lost turn was stopped before its end was saved (`stopLost`). */
  private readonly stopped = new WeakSet<TaskRuntime>();
  /** Crewmates whose turn was lost and whose end waits. */
  private readonly lost = new WeakSet<TaskRuntime>();

  constructor(private readonly core: CrewCore) {}

  /** Whether something of this task still waits to be written; `what` names one kind. */
  waits(taskId: string, what?: string): boolean {
    const held = this.waiting.get(taskId);
    return held !== undefined && (what === undefined || held.some((entry) => entry.what === what));
  }

  /**
   * Runs one step that writes. Refused, it waits here and is tried again, so
   * the steps after it still run; true when it went through. A step that fails
   * any other way would fail again, so it is named in the log and left.
   */
  attempt(taskId: string, what: string, write: () => void): boolean {
    try {
      write();
      return true;
    } catch (caught) {
      console.warn(`[crew] ${taskId}: ${what} was not saved: ${wordsOf(caught)}`);
      if (refusedWrite(caught)) this.hold(taskId, { what, write });
      return false;
    }
  }

  /** `attempt` for what someone asked for: a failure that is no refusal is theirs to hear. */
  saveOrHold(taskId: string, what: string, write: () => void): void {
    try {
      write();
    } catch (caught) {
      if (!refusedWrite(caught)) throw caught;
      console.warn(`[crew] ${taskId}: ${what} waits to be saved: ${wordsOf(caught)}`);
      this.hold(taskId, { what, write });
    }
  }

  /** `attempt` for a step that settles later. */
  async attemptLater(taskId: string, what: string, write: () => Promise<void>): Promise<void> {
    const place = this.nextPlace();
    try {
      await write();
    } catch (caught) {
      console.warn(`[crew] ${taskId}: ${what} was not saved: ${wordsOf(caught)}`);
      if (refusedWrite(caught))
        this.hold(taskId, {
          what,
          write: () => void this.attemptLater(taskId, what, write),
          place,
        });
    }
  }

  private nextPlace(): number {
    if (this.trying !== undefined) return this.trying;
    this.places += 1;
    return this.places;
  }

  /** Keeps a refused write for the next try, in its place. */
  hold(taskId: string, entry: Waiting): void {
    const held = this.waiting.get(taskId) ?? [];
    const place = entry.place ?? this.nextPlace();
    // The same turn or close asked again replaces itself; two other steps are two writes.
    const same = held.findIndex(({ what }) => what === entry.what);
    if (same >= 0 && (entry.what === "end" || entry.what === "close")) {
      this.waiting.set(taskId, held.with(same, { ...entry, place: held[same]?.place ?? place }));
      return;
    }
    const after = held.findIndex((other) => (other.place ?? 0) > place);
    this.waiting.set(
      taskId,
      held.toSpliced(after < 0 ? held.length : after, 0, { ...entry, place }),
    );
  }

  /**
   * Saves a finished turn: `end` writes all of it in one commit and answers
   * what follows once it is saved. Refused, the turn stays as it was, rows and
   * report included, so the next try saves the same end; it never runs again.
   */
  saveEnd(task: TaskRuntime, end: () => () => void, lost = false): void {
    const putBack = keepTurn(task);
    let then: () => void;
    try {
      then = this.core.options.tasks.together(end);
    } catch (caught) {
      putBack();
      if (refusedWrite(caught)) {
        console.warn(`[crew] ${task.id}: its finished turn waits to be saved: ${wordsOf(caught)}`);
        this.hold(task.id, {
          what: "end",
          task,
          write: () => this.saveEnd(task, end, lost),
          refusal: caught,
        });
      } else if (lost) {
        // Not even the plain end can be written: the crewmate goes, and the pass ends its record.
        console.error(`[crew] ${task.id}: its turn could not be ended:`, caught);
        this.core.sessions.releaseSession(task, true);
        this.core.tasks.delete(task.id);
      } else this.turnLost(task, caught);
      return;
    }
    try {
      then();
    } finally {
      this.hearLater(task);
    }
  }

  /**
   * Hears what a crewmate's session says. A client can go on by itself while
   * its finished turn still waits to be saved: what it says then belongs to
   * the next turn, so it waits behind that end, in order, and neither turn's
   * report, failure or rows stand in for the other's.
   */
  afterEnd(task: TaskRuntime, hear: () => void): void {
    const later = this.later.get(task);
    if (later) later.push(hear);
    else if (!this.waits(task.id, "end")) {
      try {
        hear();
      } catch (caught) {
        // Thrown into a session, a refused write would end the client's stream and its turn with it.
        if (!refusedWrite(caught)) throw caught;
        console.warn(`[crew] ${task.id}: a session event was not saved: ${wordsOf(caught)}`);
      }
    } else {
      this.later.set(task, [hear]);
      this.retry(task.id);
    }
  }

  /** Asks the running turn to stop, in its place behind a finished one that waits; answers the undo. */
  requestStop(task: TaskRuntime): () => void {
    let undo: (() => void) | undefined;
    let undone = false;
    this.afterEnd(task, () => {
      if (!undone) undo = task.turn.request("stop");
    });
    return () => {
      undone = true;
      undo?.();
    };
  }

  /** Hears what waited behind a finished turn, now saved, up to the next one that has to wait. */
  hearLater(task: TaskRuntime): void {
    for (;;) {
      const later = this.later.get(task);
      if (!later) return;
      if (later.length === 0 || this.core.tasks.get(task.id) !== task) {
        this.later.delete(task);
        return;
      }
      if (this.waits(task.id, "end")) return;
      try {
        later.shift()?.();
      } catch (caught) {
        console.warn(`[crew] ${task.id}: a session event was not heard: ${wordsOf(caught)}`);
      }
    }
  }

  /**
   * Saves a finished turn before something lets its crewmate go or takes its
   * place; still refused, it throws what the disk said and nothing changed.
   */
  saveTurnEnd(taskId: string): void {
    if (!this.waits(taskId, "end")) return;
    this.retry(taskId);
    const end = this.waiting.get(taskId)?.find(({ what }) => what === "end");
    if (end) throw end.refusal;
  }

  /**
   * Tries what waits for a task again, in order, on each pass and before a
   * message or a stop reads where it stands; what is refused again keeps what
   * stands behind it waiting too.
   */
  retry(taskId: string): void {
    const held = this.waiting.get(taskId);
    if (!held) return;
    for (const entry of held) {
      const now = this.waiting.get(taskId) ?? [];
      // One try can set off another, which has taken this one already.
      if (!now.includes(entry)) continue;
      const others = now.filter((other) => other !== entry);
      if (others.length > 0) this.waiting.set(taskId, others);
      else this.waiting.delete(taskId);
      // A crewmate let go meanwhile took its unsaved turn with it.
      if (entry.task && this.core.tasks.get(taskId) !== entry.task) continue;
      const outer = this.trying;
      this.trying = entry.place;
      try {
        this.attempt(taskId, entry.what, entry.write);
      } finally {
        this.trying = outer;
      }
      if (this.waiting.get(taskId)?.some((other) => !others.includes(other))) return;
    }
  }

  /** The regular pass: every refused write again, then the records with no crewmate behind them. */
  pass(): void {
    for (const taskId of [...this.waiting.keys()]) this.retry(taskId);
    const seen = new Set<string>();
    for (const record of this.core.options.tasks.listActive()) {
      if (!this.leftRunning(record)) continue;
      // A start or an open can stand between two of its steps, so one look proves nothing.
      if (this.unbacked.has(record.id)) this.endLeft(record.id);
      else seen.add(record.id);
    }
    this.unbacked = seen;
  }

  /** The quit's last try, while the record can still be written. */
  flush(): void {
    for (const taskId of [...this.waiting.keys()]) this.retry(taskId);
    this.waiting.clear();
  }

  /** Whether the record of a task on this computer says its crewmate works. */
  saysRunning(taskId: string): boolean {
    const record = this.core.options.tasks.get(taskId);
    return (
      record?.status === "active" &&
      !record.deviceId &&
      (record.activity === "running" || record.activity === "starting")
    );
  }

  /** The record says a crewmate works here, and nothing is there or on its way. */
  leftRunning(record: TaskRecord): boolean {
    return (
      this.saysRunning(record.id) &&
      !this.core.tasks.has(record.id) &&
      !this.waits(record.id) &&
      // A drop or another close lets the crewmate go before its record closes.
      !this.core.settling.locks.atWork(record.id) &&
      !this.core.starts.underWay(record.id) &&
      !this.core.sessions.opening(record.id)
    );
  }

  /** Ends a record left running with no crewmate: a stop or a cancel at once, any other on the pass. */
  endLeft(taskId: string): void {
    const record = this.core.options.tasks.get(taskId);
    if (!record || !this.leftRunning(record)) return;
    const { starts } = this.core.options.tasks;
    this.attempt(taskId, "left-running", () => {
      // Tried again later, it finds what a close or a start since then made of the record.
      if (!this.saysRunning(taskId) || this.core.tasks.has(taskId)) return;
      const returned = starts.beganNothing(taskId);
      if (returned) starts.returnUnbegun(taskId);
      else this.interrupt(taskId);
      this.tell(record, undefined, returned);
      this.core.facts.broadcastCrewCounts();
    });
  }

  /**
   * A turn whose own run failed before its model answered, or whose end can
   * never be saved: nothing is left that would end it, so it ends here as
   * interrupted, its rows back on the lane for the next turn.
   */
  turnLost(task: TaskRuntime, caught: unknown): void {
    if (this.core.disposed() || this.core.tasks.get(task.id) !== task) return;
    console.error(`[crew] ${task.id}: a turn ended without its record:`, caught);
    if (task.turn.closing) {
      this.core.sessions.finish(task, "cancelled");
      return;
    }
    // Only a refused record holds the next turn back until it takes writes again. After any other
    // failure, a transcript with no space included, the same rows can meet it again at once: they
    // spend an attempt each time.
    const spend = !REFUSED.test(codeOf(caught));
    const record = this.core.options.tasks.get(task.id);
    this.lost.add(task);
    const end = () => {
      const { inbox } = this.core.options;
      const rows = task.turn.takeRows();
      const heard = task.heardRows;
      if (this.stopped.has(task)) inbox.ack(rows.filter((id) => heard?.has(id)));
      else if (spend) inbox.release(rows);
      this.interrupt(task.id);
      task.turn.rest();
      return () => {
        this.lost.delete(task);
        this.stopped.delete(task);
        this.core.sessions.releaseLost(task);
        this.core.settling.locks.turnEnded(task.id);
        if (record) this.tell(record, caught, false);
        this.core.facts.broadcastCrewCounts();
      };
    };
    this.saveEnd(task, end, true);
  }

  /**
   * A stop of a turn that was lost and whose end still waits: as after any stopped turn, the words
   * it had read do not go again, or the task would start once more by itself.
   */
  stopLost(taskId: string): void {
    const task = this.core.tasks.get(taskId);
    if (task && this.lost.has(task) && this.waits(taskId, "end")) this.stopped.add(task);
  }

  /** The record of a turn that never ended by itself, in one commit: at rest, stalled, its rows back on the lane. */
  private interrupt(taskId: string): void {
    const { tasks, inbox } = this.core.options;
    const now = this.core.now();
    tasks.together(() => {
      inbox.reparkUndelivered(inbox.inFlight(taskId).map((row) => row.id));
      tasks.turns.setActivity(taskId, "interrupted");
      tasks.turns.markIdle(taskId, { at: now });
      // The wake that follows (`tell`) is the idle ladder's own second rung, so the task reads as stalled from
      // now on and the ladder asks again if nothing moves it.
      tasks.turns.recordRecovery(taskId, { rung: 2, count: 1, at: now });
    });
  }

  private tell(record: TaskRecord, caught: unknown, returned: boolean): void {
    this.attempt(record.id, "record-refused-wake", () => {
      this.core.hooks().notifyOp(
        {
          facts: {
            kind: "record-refused",
            task: { id: record.id, title: record.title },
            ...(caught === undefined
              ? {}
              : { error: capWithOverflow(wordsOf(caught), "turn-error") }),
            ...(returned ? { returned: true as const } : {}),
          },
        },
        "agent",
        record.id,
      );
    });
  }
}

/**
 * The turn as it stands, to put back when the commit that ends it is refused.
 * Everything between runs in one synchronous step, so nothing else changed it.
 */
export function keepTurn(task: TaskRuntime): () => void {
  const kept = { ...task };
  const turn = task.turn.keep();
  return () => {
    for (const key of Object.keys(task) as (keyof TaskRuntime)[])
      if (!(key in kept)) delete (task as Partial<TaskRuntime>)[key];
    Object.assign(task, kept);
    turn();
  };
}

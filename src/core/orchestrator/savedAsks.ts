import { randomUUID } from "node:crypto";
import type { Said } from "@shared/i18n/said";
import { type AskEffect, hearingEffects } from "../askEffect";
import { capWithOverflow } from "../overflow";
import { formatServedLocalTime } from "../prompts/timeZone";
import type { BoundTool, FirstStep, SavedAskKind, SavedStep, ToolOutput } from "../session/tools";
import { logSlow, noting } from "../waitedOn";
import type { AskSource } from "./askCapture";
import { callOf } from "./commandWaits";
import type { CommandAnsweredFacts } from "./commandWakes";
import type { SavedTurn } from "./firstmateTurn";
import { type SavedAsk, savedAsksByTask } from "./savedAskRecord";

/**
 * The first mate's asks that can wait on Git, a project's host, another
 * computer, a lock or a running turn (docs/firstmate-runaway-hardening.md,
 * "A command that saves first"). The command's first step reads only the
 * app's own record and refuses or saves; the turn reads that it is saved and
 * goes on. This owner carries each saved ask out, one at a time and in the
 * order given for each task, and goes on with them after a restart. A plain
 * success tells nobody and shows on the task; any other end arrives once, as
 * a late command's answer does.
 *
 * An ask takes effect at most once: the write that makes the effect also
 * marks the ask (`askEffect.ts`), and a marked ask never runs again. It is
 * forgotten in one write with the message that tells how it ended, or after
 * its plain success, so a restart leaves each one saved, done or told.
 */

/** A command's two steps, with the source its call named taken apart once. */
export type SavingSteps = {
  first(params: unknown): { step: FirstStep; input: Record<string, unknown>; source?: AskSource };
  /** The second step, on the source and turn the ask was saved with. */
  carry(ask: SavedAsk, signal: AbortSignal): Promise<ToolOutput>;
  /** Finishes what an ask whose effect was made before the app closed left open, and answers what it still has to say. */
  resumed(ask: SavedAsk): ToolOutput | Promise<ToolOutput>;
};

export type SavedAskStore = {
  saved(): readonly SavedAsk[];
  save(asks: readonly SavedAsk[]): void;
  /** Queue the wake with `alongside` in one write. */
  queue(facts: CommandAnsweredFacts, alongside: () => void): void;
};

export type SavedAsksHost = {
  now(): number;
  /** The app is quitting: nothing more is carried, and the next start goes on. */
  disposed(): boolean;
  heldTurn(): SavedTurn;
  /** The captain's messages a call is for. */
  asksOf(params: unknown): readonly string[];
  store(): SavedAskStore;
  /** Resolves once what was saved until now is on the disk. */
  onDisk(): Promise<void>;
  steps(tool: string): SavingSteps | undefined;
  /** The task's key or the project's name. */
  nameOf(on: SavedStep["on"]): string;
  /** An ask that did not take effect: the task keeps why, in the write that queues its message. */
  notDone(ask: SavedAsk, why: { text: string; said?: Said }): void;
  /** An ask was saved or ended: its task's row shows it or stops showing it. */
  changed(on: SavedStep["on"]): void;
  drain(): void;
};

const EFFECTS: Readonly<Record<SavedAskKind, AskEffect>> = {
  close: "close",
  merge: "close",
  land: "close",
  discard: "close",
  move: "move",
  "move-cancel": "move",
  review: "file",
  replace: "file",
  batch: "batch",
};

/** The asks that end their task: a second one while one is saved has nothing of its own to do. */
const ENDS: ReadonlySet<SavedAskKind> = new Set(["close", "merge", "land", "discard"]);

// i18n-exempt: served to the first mate in English
const UNDERWAY: Readonly<Record<SavedAskKind, string>> = {
  close: "closing",
  merge: "merging",
  land: "merging on this computer",
  discard: "being discarded",
  move: "starting its move",
  "move-cancel": "cancelling its move",
  review: "starting its review",
  replace: "starting another attempt",
  batch: "answering its held batch",
};

/** The asks that change what the record says of a move, so a move asked behind one is read only when its turn comes. */
const MOVES: ReadonlySet<SavedAskKind> = new Set(["move", "move-cancel"]);

/** The tools that answer in place and in prose about one task, and then also say what is saved on it. */
const SAYS_UNDERWAY: ReadonlySet<string> = new Set([
  "steer_crewmate",
  "interrupt_crewmate",
  "update_task",
  "move_task",
]);

/** How the answer of a command that saved its ask opens. */
// i18n-exempt: served to the first mate in English
export const SAVED_ANSWER = "Saved, and carried out behind this answer";

function laneOf(on: SavedStep["on"]): string {
  return "task" in on ? on.task : `project:${on.project}`;
}

export class SavedAsks {
  /** The lanes with an ask being carried out now. */
  private readonly carrying = new Set<string>();

  constructor(private readonly host: SavedAsksHost) {}

  /** What is being done to each task with an ask saved on it, by task id. */
  byTask(): ReadonlyMap<string, string> {
    const asks = savedAsksByTask(this.host.store().saved());
    return new Map([...asks].map(([id, ask]) => [id, this.underway(ask)]));
  }

  /** Whether an ask saved for this message is still to end. */
  openFor(askId: string): boolean {
    return this.host
      .store()
      .saved()
      .some(({ asks }) => asks.includes(askId));
  }

  /** The start: every ask an earlier run of the app saved goes on. */
  resume(): void {
    for (const ask of this.host.store().saved()) this.carryOn(laneOf(ask.on));
  }

  /** The purge: no saved ask outlives the conversation it was asked in, and one under way ends untold. */
  forgetAll(): void {
    const saved = this.host.store().saved();
    this.host.store().save([]);
    for (const { on } of saved) this.host.changed(on);
  }

  /** `tool` with its first step run in place and its second behind the answer. */
  first<Tool extends BoundTool>(tool: Tool, steps: SavingSteps | undefined): Tool {
    if (!steps && !SAYS_UNDERWAY.has(tool.name)) return tool;
    return {
      ...tool,
      run: async (params: unknown, signal?: AbortSignal) =>
        (steps && this.ask(tool, steps, params)) ??
        this.withUnderway(params, await tool.run(params, signal)),
    };
  }

  /** The first step: it waits on nothing. Nothing comes back for a call that answers in place. */
  private ask(tool: BoundTool, steps: SavingSteps, params: unknown): ToolOutput | undefined {
    const call = callOf(tool.name, params);
    const saved = this.host.store().saved();
    // The same ask again has nothing to do only while nothing else was asked after it.
    const same = saved.findLast(({ key }) => key === call.key);
    if (same && saved.findLast(({ on }) => laneOf(on) === laneOf(same.on)) === same)
      return this.alreadySaved(same);
    const { step, input, source } = steps.first(params);
    if (!step) return undefined;
    const about = step.save ? step.save.on : step.on;
    const ahead = about ? saved.filter((ask) => laneOf(ask.on) === laneOf(about)) : [];
    // What the record says of a move changes once the one saved ahead is carried out.
    const save =
      step.save ?? (ahead.some((ask) => MOVES.has(ask.kind)) ? step.behindMove : undefined);
    if (step.answer && !save) {
      const [oldest] = ahead;
      return oldest
        ? { ...step.answer, text: `${step.answer.text} ${this.underway(oldest)}.` }
        : step.answer;
    }
    if (!save) return undefined;
    const { on, kind, head, note } = save;
    const ending = ENDS.has(kind) ? ahead.find((ask) => ENDS.has(ask.kind)) : undefined;
    if (ending) return this.alreadySaved(ending);
    const ask: SavedAsk = {
      id: randomUUID(),
      ...call,
      tool: tool.name,
      params: input,
      on,
      kind,
      ...(head ? { head } : {}),
      asks: [...this.host.asksOf(params)],
      askedAt: this.host.now(),
      ...(source ? { source } : {}),
      turn: this.host.heldTurn(),
    };
    this.host.store().save([...saved, ask]);
    this.host.changed(on);
    this.carryOn(laneOf(on));
    const before = ahead.at(-1);
    return {
      // i18n-exempt: served to the first mate in English
      text: `${SAVED_ANSWER}${before ? `, after what was asked before it: ${this.underway(before)}` : ""}. ${this.underway(ask)}. If it simply succeeds you hear nothing and the record shows it; a refusal, a failure or any other result arrives once as a message. Do not run it again, and do not say it is done before the record shows it.${note ? ` ${note}` : ""}`,
    };
  }

  private alreadySaved(ask: SavedAsk): ToolOutput {
    return {
      // i18n-exempt: served to the first mate in English
      text: `Nothing new was saved: ${this.underway(ask)}. A refusal, a failure or any other result than that arrives once as a message.`,
    };
  }

  /** What a saved ask does now, such as "INF-1 is closing since 5:33 PM". */
  private underway({ on, kind, askedAt }: SavedAsk): string {
    // i18n-exempt: served to the first mate in English
    return `${this.host.nameOf(on)} is ${UNDERWAY[kind]} since ${formatServedLocalTime(askedAt)}`;
  }

  private withUnderway(params: unknown, output: ToolOutput): ToolOutput {
    const named = (params as { task_id?: unknown } | null)?.task_id;
    if (typeof named !== "string") return output;
    const ask = this.host
      .store()
      .saved()
      .find(({ on }) => "task" in on && (on.task === named || this.host.nameOf(on) === named));
    return ask ? { ...output, text: `${output.text}\n${this.underway(ask)}.` } : output;
  }

  /** Carries a lane's asks out in the order they were given, one at a time. */
  private carryOn(lane: string): void {
    if (this.carrying.has(lane) || this.host.disposed()) return;
    const next = this.host
      .store()
      .saved()
      .find((ask) => laneOf(ask.on) === lane);
    if (!next) return;
    this.carrying.add(lane);
    this.carry(next).then(
      () => {
        this.carrying.delete(lane);
        this.carryOn(lane);
      },
      // Its end could not be written: the lane waits for the next start rather than run it again.
      (caught: unknown) => console.error(`[firstmate] ${next.command} could not end:`, caught),
    );
  }

  private async carry(ask: SavedAsk): Promise<void> {
    await this.host.onDisk();
    if (this.host.disposed() || !this.saved(ask.id)) return;
    const began = this.host.now();
    const stop = new AbortController();
    const { done, waited } = noting(async () => {
      const steps = this.host.steps(ask.tool);
      // i18n-exempt: served to the first mate in English
      if (!steps) throw new Error(`This version of Infinitary has no ${ask.command}.`);
      if (ask.took !== undefined) return steps.resumed(ask);
      return hearingEffects(
        (effect, ref) => this.took(ask, effect, ref),
        () => steps.carry(ask, stop.signal),
      );
    });
    const outcome = await done.then(
      (output) => ({ output }),
      (error: unknown) => ({ error }),
    );
    logSlow(ask.command, this.host.now() - began, waited());
    this.end(ask, outcome);
  }

  private saved(id: string): SavedAsk | undefined {
    return this.host
      .store()
      .saved()
      .find((ask) => ask.id === id);
  }

  /** Runs inside the write that makes the effect. */
  private took(ask: SavedAsk, effect: AskEffect, ref: string): void {
    if (effect !== EFFECTS[ask.kind]) return;
    if (effect !== "file" && ref !== ("task" in ask.on ? ask.on.task : ask.on.project)) return;
    const now = this.saved(ask.id);
    if (!now || now.took !== undefined) return;
    this.replace(ask.id, { ...now, took: ref });
  }

  private replace(id: string, next?: SavedAsk): void {
    const store = this.host.store();
    store.save(store.saved().flatMap((ask) => (ask.id !== id ? [ask] : next ? [next] : [])));
  }

  private end(ask: SavedAsk, outcome: { output: ToolOutput } | { error: unknown }): void {
    // Quitting ends work early: the ask stays saved, and the next start goes on with it.
    if (this.host.disposed()) return;
    // A purge dropped it, and with it whom its answer is for.
    if (!this.saved(ask.id)) return;
    const store = this.host.store();
    const failed = "error" in outcome;
    if (!failed && outcome.output.plain)
      store.save(store.saved().filter(({ id }) => id !== ask.id));
    else {
      const text = failed
        ? outcome.error instanceof Error
          ? outcome.error.message
          : String(outcome.error)
        : outcome.output.text;
      const pictures = failed ? 0 : (outcome.output.images?.length ?? 0);
      store.queue(
        {
          kind: "command-answered",
          key: ask.key,
          command: ask.command,
          given: ask.given,
          asks: ask.asks,
          outcome: failed ? "refused" : "answered",
          seconds: Math.max(0, Math.round((this.host.now() - ask.askedAt) / 1000)),
          answer: capWithOverflow(text, "command-answer"),
          ...(pictures > 0 ? { pictures } : {}),
        },
        () => {
          const done = this.saved(ask.id)?.took !== undefined;
          this.replace(ask.id);
          const said = failed ? undefined : outcome.output.said;
          if (!done) this.host.notDone(ask, { text, ...(said ? { said } : {}) });
        },
      );
      this.host.drain();
    }
    this.host.changed(ask.on);
  }
}

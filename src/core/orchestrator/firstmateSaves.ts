import type { Said } from "@shared/i18n/said";
import { refusalRead } from "../axi/appToolWords";
import { onceOnDisk } from "../session/onceOnDisk";
import type { BoundTool, FirstStep, ToolOutput } from "../session/tools";
import { savedAskNotDoneSaid } from "../tasks/savedAskLine";
import type { TaskService } from "../tasks/taskService";
import type { AskCapture, AskSource } from "./askCapture";
import { CommandWaits, type CommandWaitsHost, commandStore } from "./commandWaits";
import { afterMergeWords } from "./deliveryWakes";
import type { FirstmateAgentOptions } from "./firstmateAgentOptions";
import { type LateTurn, type SavedTurn, savedTurn, sourceIn } from "./firstmateTurn";
import type { SavedAsk } from "./savedAskRecord";
import { SavedAsks, type SavingSteps } from "./savedAsks";
import { takenBackOf, takenBackRefusalText } from "./takeBack";

/** What the first mate's seat lends the commands that outlive a turn. */
export type SavesSeat = Omit<CommandWaitsHost<LateTurn>, "store"> & {
  options(): FirstmateAgentOptions;
  /** Builds the first mate's tools, which hands `bounded` each one's steps. */
  buildTools(over: () => boolean, writingModel: () => undefined): unknown;
  /** A task's ask was saved or ended: the messages it was for may be answered now. */
  asksMoved(): void;
};

/**
 * The first mate's commands past their own answer: one that waited too long
 * (`CommandWaits`), and one that saves first (`SavedAsks`;
 * docs/firstmate-runaway-hardening.md, "A command that saves first").
 */
export class FirstmateSaves {
  readonly waits: CommandWaits<LateTurn>;
  private readonly asks: SavedAsks;
  private readonly steps = new Map<string, SavingSteps>();

  constructor(private readonly seat: SavesSeat) {
    const options = () => seat.options();
    const store = () => commandStore(options().settings, options().inbox);
    const shared = {
      now: () => seat.now(),
      disposed: () => seat.disposed(),
      asksOf: (params: unknown) => seat.asksOf(params),
      drain: () => seat.drain(),
    };
    this.waits = new CommandWaits({ ...shared, heldTurn: () => seat.heldTurn(), store });
    this.asks = new SavedAsks({
      ...shared,
      heldTurn: () => savedTurn(seat.heldTurn()),
      store: () => ({
        saved: () => options().settings.getFirstmateSavedAsks(),
        save: (asks) => options().settings.setFirstmateSavedAsks(asks),
        queue: (facts, alongside) => store().queue(facts, alongside),
      }),
      onDisk: () => options().onDisk?.() ?? Promise.resolve(),
      steps: (tool) => {
        // After a restart an ask goes on before the first turn has given the first mate its tools.
        if (this.steps.size === 0)
          seat.buildTools(
            () => false,
            () => undefined,
          );
        return this.steps.get(tool);
      },
      nameOf: (on) =>
        "task" in on
          ? options().tasks.get(on.task)?.key || on.task
          : (options().repos.get(on.project)?.name ?? on.project),
      notDone: (ask, why) => noteNotDone(options().tasks, ask, why),
      changed: (on) => {
        if ("task" in on) options().tasks.refreshPresentation([on.task]);
        seat.asksMoved();
      },
    });
  }

  /** `tool` held to its first step, or to the time a command that answers in place may take. */
  bounded<Tool extends BoundTool>(
    tool: Tool,
    steps: SavingSteps | undefined,
    over: () => boolean,
  ): Tool {
    if (steps) this.steps.set(tool.name, steps);
    const first = this.asks.first(tool, steps);
    return this.waits.bound(onceOnDisk(first, this.seat.options().onDisk), over);
  }

  /** Whether a command run for this message is still to end, or its answer waits unread. */
  openFor(askId: string): boolean {
    return this.waits.openFor(askId) || this.asks.openFor(askId);
  }

  /** What is saved on each task, in words, by task id. */
  byTask(): ReadonlyMap<string, string> {
    return this.asks.byTask();
  }

  /** The start: lost commands are told, and saved ones go on. */
  resume(): void {
    this.waits.recover();
    this.asks.resume();
  }

  forgetAll(): void {
    this.waits.forgetAll();
    this.asks.forgetAll();
  }
}

/** The task keeps what was asked of it and did not happen, with why, unless the refusal itself kept it there. */
function noteNotDone(
  tasks: TaskService,
  { on, kind }: SavedAsk,
  why: { text: string; said?: Said },
): void {
  if (!("task" in on) || kind === "batch" || !tasks.get(on.task)) return;
  const noted = tasks.eventsOfKinds(on.task, ["note"]).at(-1)?.text;
  if (noted !== refusalRead(why.text))
    tasks.note(on.task, savedAskNotDoneSaid(kind, why), { news: true });
}

/** What a saving tool's steps need of the first mate's tool host. */
export type StepsHost = {
  asks: AskCapture;
  tasks: TaskService;
  /** Why the call is refused before anything is read of it: an answer-only turn, a message taken back. */
  refused(params: unknown): string | undefined;
  /** Runs work as the turn it was asked in. */
  inTurn<T>(turn: SavedTurn, work: () => T): T;
  /** Goes on with what the effect an earlier run of the app made still leaves to do, and answers what it has to say. */
  finish(ask: SavedAsk): Promise<string | undefined>;
  /** The effect is the turn's action and its message's work, as the tool itself records it. */
  credit(ask: SavedAsk): void;
};

type Attribute = (params: unknown) => { input: Record<string, unknown>; source?: AskSource };

/** `tool`'s two steps, or nothing when it has no first one. */
export function savingSteps(
  tool: Pick<BoundTool, "first" | "run">,
  attribute: Attribute,
  host: StepsHost,
): SavingSteps | undefined {
  const { first } = tool;
  if (!first) return undefined;
  /** The ask's own turn and source, so its authority is read again as it was when asked. */
  const asAsked = <T>(ask: SavedAsk, work: () => T): T =>
    host.inTurn(ask.turn, () => host.asks.withSource(sourceIn(ask.turn, ask.source), work));
  return {
    first: (params) => {
      const refused = host.refused(params);
      if (refused) return { step: { answer: { text: refused } } satisfies FirstStep, input: {} };
      const { input, source } = attribute(params);
      return {
        step: host.asks.withSource(source, () => first(input)),
        input,
        ...(source ? { source } : {}),
      };
    },
    carry: async (ask, signal) => {
      const takenBack = takenBackOf(host.tasks, ask.asks);
      if (takenBack) return { text: takenBackRefusalText(takenBack) };
      return readAsAsked(ask, await asAsked(ask, () => tool.run(ask.params, signal)));
    },
    resumed: (ask) =>
      asAsked(ask, async () => {
        host.credit(ask);
        const text = await host.finish(ask);
        return text ? { text } : { text: "", plain: true };
      }),
  };
}

/** A review of another version than the one the record named is another result than the one asked for. */
function readAsAsked(ask: SavedAsk, output: ToolOutput): ToolOutput {
  const read = output.details?.reviewHead;
  if (!ask.head || typeof read !== "string" || read === ask.head) return output;
  const { plain: _plain, ...told } = output;
  return {
    ...told,
    // i18n-exempt: served to the first mate in English
    text: `${output.text} The task's record named ${ask.head.slice(0, 7)} when you asked.`,
  };
}

/** What follows a close, which the first mate hears though the close itself is silent. */
export function afterCloseWords(tasks: TaskService, taskId: string): string {
  const { delivery } = tasks;
  const filed = delivery.filedAfterMergeSteps(taskId);
  const own = delivery.firstmateAfterMergeSteps(taskId);
  const raised = delivery.raisedRequiredActions(taskId);
  return filed.length + own.length + raised.length > 0 ? afterMergeWords(filed, own, raised) : "";
}

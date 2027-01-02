import * as m from "@shared/i18n/messages.generated";
import {
  type Said,
  type SaidPart,
  said,
  saidPart,
  saidPartSchema,
  wordSaid,
} from "@shared/i18n/said";
import type { TaskView } from "@shared/tasks";
import { refusalRead } from "../axi/appToolWords";
import type { SavedAskKind } from "../session/tools";
import { sinceWords } from "./queueWait";

/** What the first mate asked of a task and when: the oldest still to be carried out. */
export type SavedAskFact = { kind: SavedAskKind; askedAt: number };

/** What each ask on a task does to it; a batch's answer is its project's, on no task's row. */
const SAID: Readonly<Record<Exclude<SavedAskKind, "batch">, SaidPart>> = {
  close: saidPart("taskSavedAskClosing"),
  merge: saidPart("taskSavedAskMerging"),
  land: saidPart("taskSavedAskMerging"),
  discard: saidPart("taskSavedAskDiscarding"),
  move: saidPart("taskSavedAskMoveStarting"),
  "move-cancel": saidPart("taskSavedAskMoveCancelling"),
  review: saidPart("taskSavedAskReviewing"),
  replace: saidPart("taskSavedAskReplacing"),
};

/** What a task's Activity says of each ask on it that did not take effect. */
const NOT_DONE: Readonly<Record<Exclude<SavedAskKind, "batch">, (why: string | SaidPart) => Said>> =
  {
    close: (why) => said("taskSavedAskNotClosed", { why }),
    merge: (why) => said("taskSavedAskNotMerged", { why }),
    land: (why) => said("taskSavedAskNotMerged", { why }),
    discard: (why) => said("taskSavedAskNotDiscarded", { why }),
    move: (why) => said("taskSavedAskNotMoveStarted", { why }),
    "move-cancel": (why) => said("taskSavedAskNotMoveCancelled", { why }),
    review: (why) => said("taskSavedAskNotReviewed", { why }),
    replace: (why) => said("taskSavedAskNotReplaced", { why }),
  };

/**
 * That an ask did not take effect, and why: the refusal's own fact in the line, or as the line when it
 * is a whole sentence with a reason of its own; else its words, without what they tell the first mate to do.
 */
export function savedAskNotDoneSaid(
  kind: Exclude<SavedAskKind, "batch">,
  refusal: { text: string; said?: Said },
): Said {
  const { said: own } = refusal;
  if (!own) return NOT_DONE[kind](refusalRead(refusal.text));
  const fact = saidPartSchema.safeParse(own);
  return fact.success ? NOT_DONE[kind](fact.data) : own;
}

/** The line a task's row and record say while the app carries out what was asked of it. */
export function savedAskLine(ask: SavedAskFact | undefined): TaskView["savedAsk"] {
  if (!ask || ask.kind === "batch") return undefined;
  const doing = SAID[ask.kind];
  return {
    line: m.taskQueueWaitSince({
      wait: wordSaid(doing) ?? doing.m,
      since: sinceWords(ask.askedAt),
    }),
    since: ask.askedAt,
    said: doing,
  };
}

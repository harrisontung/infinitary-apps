import {
  type AllowedReader,
  type AlreadyAllowed,
  alreadyAllowedWords,
  type CaptainAllowance,
} from "@shared/captainAllowances";
import type { Card } from "@shared/cards";
import type { HoldOverride } from "@shared/holds";
import { type LiveValidation, validationAnswerCard } from "@shared/liveValidation";
import { appTool } from "../axi/appToolWords";
import {
  readerSavedAnswer,
  readerSavedLine,
  withReaderDataReminder,
} from "../orchestrator/readerData";
import { type FamilyTasks, wordsFence } from "./readerChoiceLines";

/**
 * The captain's words wherever an agent is served them outside a task's
 * timeline, by the rule its lines follow (`readerChoiceLines.ts`): a button's
 * label, and what a yes on its card covers, between an unsafe data reader's
 * marks when its words reach that card, and what the captain typed as written
 * (docs/agents-reach.md, "An unsafe data reader"). The record keeps them
 * unmarked, for the captain's screens and for the rules that compare them.
 */
export type WordsTasks = FamilyTasks & {
  /** A card as the record holds it. */
  capture: { card(id: string): Card | undefined };
};

/**
 * How the words are served: `line` inside a text, which then ends with the one
 * reminder (`withReaderDataReminder`), or `answer` in a field read by itself.
 */
export type WordsForm = "line" | "answer";

/**
 * What marks the words on `card`, as `wordsFence` reads it: null where the
 * captain typed them, empty where nothing says which card, and undefined where
 * the record does not say.
 */
function marking(
  words: string,
  card: string | null | undefined,
  taskId: string,
  tasks: WordsTasks,
  form: WordsForm,
): (words: string) => string {
  const fence = wordsFence(words, card, taskId, tasks, tasks.capture);
  const mark = form === "line" ? readerSavedLine : readerSavedAnswer;
  return (kept) => (fence && kept ? mark(fence, kept) : kept);
}

/** An override as an agent is served it; a direction's words are no card's. `taskId` is the task it stands on, or a part of it. */
export function servedOverride<Override extends Pick<HoldOverride, "words" | "card" | "direction">>(
  override: Override,
  taskId: string,
  tasks: WordsTasks,
  form: WordsForm,
): Override {
  const card = override.direction ? null : override.card;
  return {
    ...override,
    words: marking(override.words, card, taskId, tasks, form)(override.words),
  };
}

/** A recorded yes as an agent is served it. `taskId` is the task it was given on, or one it reaches. */
export function servedAllowance<Yes extends Pick<CaptainAllowance, "words" | "covers" | "card">>(
  yes: Yes,
  taskId: string,
  tasks: WordsTasks,
  form: WordsForm,
): Yes {
  const mark = marking(yes.words, yes.card, taskId, tasks, form);
  return { ...yes, words: mark(yes.words), covers: mark(yes.covers) };
}

/** A task's live validation as an agent is served it: the captain's saved answer to each request it holds. */
export function servedAnswers<Validation extends Pick<LiveValidation, "permissions">>(
  validation: Validation,
  taskId: string,
  tasks: WordsTasks,
  form: WordsForm,
): Validation {
  return {
    ...validation,
    permissions: validation.permissions.map((permission) => {
      const { answer } = permission;
      if (!answer) return permission;
      const mark = marking(answer.label, validationAnswerCard(permission), taskId, tasks, form);
      return { ...permission, answer: { ...answer, label: mark(answer.label) } };
    }),
  };
}

/** The "already allowed" list as a turn reads it (`alreadyAllowedWords`), ended by the reminder for the marks it holds. */
export function servedAllowedWords(allowed: AlreadyAllowed, reader: AllowedReader): string {
  return withReaderDataReminder(alreadyAllowedWords(allowed, reader, appTool("github_write")));
}

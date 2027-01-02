import type { Card, CardAction } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import {
  TERMINAL_HERE_OP,
  TERMINAL_STEP_OP,
  type TerminalHerePress,
  terminalHerePressSchema,
  terminalStepPressSchema,
} from "@shared/terminalStep";
import type { TerminalRun } from "@shared/terminals";
import { create } from "zustand";

/**
 * The terminal open in a step's card in this window (docs/terminals.md, "A
 * step in its card"): the step as its Run here button carried it, and once
 * it runs, which run. Before the person's Return only this window knows.
 */
export type StepTerminal = {
  press: TerminalHerePress;
  run?: TerminalRun;
  /** How `run` stopped being followed: its command ended, or its computer holds it no more. */
  over?: "ended" | "gone";
  /** The person opened it in this window, so nothing covers it. */
  uncovered: boolean;
  /** The person's press asks for the keyboard, once the terminal is drawn. */
  focus: boolean;
};

export const useStepTerminals = create<Record<string, StepTerminal | undefined>>(() => ({}));

/** Runs whose terminal the person closed, which a late board must not open again. */
const closed = new Set<string>();

function change(cardId: string, part: Partial<StepTerminal>): void {
  const open = useStepTerminals.getState()[cardId];
  if (open) useStepTerminals.setState({ [cardId]: { ...open, ...part } });
}

/** What a card's Run here button carries, or undefined for a card with none. */
export function herePress(card: Pick<Card, "actions">): TerminalHerePress | undefined {
  for (const { effect } of card.actions) {
    if (effect?.kind !== "host" || effect.op !== TERMINAL_HERE_OP) continue;
    try {
      return terminalHerePressSchema.parse(JSON.parse(effect.arg ?? ""));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Whether a card's button starts its step's command. */
export function runsStep({ effect }: Pick<CardAction, "effect">): boolean {
  return (
    effect?.kind === "host" && (effect.op === TERMINAL_STEP_OP || effect.op === TERMINAL_HERE_OP)
  );
}

/** Whether a button is the Run again that opens the person's own terminal. */
function opensAgain({ effect }: CardAction): boolean {
  try {
    return (
      terminalStepPressSchema.parse(JSON.parse(effect?.kind === "host" ? (effect.arg ?? "") : ""))
        .again === true
    );
  } catch {
    return false;
  }
}

/**
 * A card's buttons as this page draws them where its step offers both ways to
 * run. The card overlay draws no terminal, so there Run in Terminal takes Run
 * here's place; a window keeps both, or only its own once one is Run again.
 */
export function drawnRuns(actions: readonly CardAction[], overlay: boolean): readonly CardAction[] {
  const by = (op: string) =>
    actions.find(({ effect }) => effect?.kind === "host" && effect.op === op);
  const [terminal, here] = [by(TERMINAL_STEP_OP), by(TERMINAL_HERE_OP)];
  if (!terminal || !here) return actions;
  if (!overlay) return opensAgain(terminal) ? actions.filter((one) => one !== terminal) : actions;
  const { variant, default: leads } = here;
  return actions
    .filter((one) => one !== here)
    .map((one) =>
      one === terminal
        ? { ...one, ...(variant ? { variant } : {}), ...(leads ? { default: leads } : {}) }
        : one,
    );
}

/** Why a card's buttons that run its step are off: the command already runs in the card, here or in another window. */
export function runsInCardWords(
  card: Pick<Card, "actions">,
  open: StepTerminal | undefined,
  run: TerminalRun | undefined,
): string | null {
  const out = run ?? (open?.over ? undefined : open?.run);
  if (!out) return null;
  const named = herePress(card)?.computers.find(({ id }) => id === out.computer);
  return m.cardRequiredActionHereOpen({ computer: named?.name ?? out.computer });
}

/** Run here was pressed: the terminal the step runs in, or a prompt with its command. */
export function openStepTerminal(card: Pick<Card, "id" | "actions">): void {
  const press = herePress(card);
  if (!press) return;
  const open = useStepTerminals.getState()[card.id];
  const runs = open?.run && !open.over ? { run: open.run } : {};
  useStepTerminals.setState({ [card.id]: { press, ...runs, uncovered: true, focus: true } });
}

/** A run this window hears of, started here or in another window. */
export function stepTerminalRuns(cardId: string, press: TerminalHerePress, run: TerminalRun): void {
  const open = useStepTerminals.getState()[cardId];
  if (open?.run?.id === run.id || closed.has(run.id)) return;
  useStepTerminals.setState({
    [cardId]: { press, run, uncovered: open?.uncovered ?? false, focus: open?.focus ?? false },
  });
}

/** An ended terminal its computer let go later still reads as ended. */
export function stepTerminalOver(cardId: string, over: "ended" | "gone"): void {
  if (!useStepTerminals.getState()[cardId]?.over) change(cardId, { over });
}

export function uncoverStepTerminal(cardId: string): void {
  change(cardId, { uncovered: true, focus: true });
}

export function stepTerminalFocused(cardId: string): void {
  change(cardId, { focus: false });
}

export function closeStepTerminal(cardId: string): void {
  const run = useStepTerminals.getState()[cardId]?.run;
  if (run) closed.add(run.id);
  useStepTerminals.setState({ [cardId]: undefined });
}

import { cardTakesReplies } from "@shared/cards";
import { useEffect, useState } from "react";
import type { Unprepared } from "../../cards/stageMarks";
import { usePointedCard } from "../../plugins/point/pointedCard";
import type { StackEntry } from "../stack";
import { useShellStore } from "../store";
import { PREPARED_ACTIVITY, PREPARED_REST_MS, useAtRest } from "./atRest";
import {
  type EntryView,
  entryToPrepare,
  entryView,
  unpreparable,
  type ViewFacts,
} from "./entryView";

/** Whether the window is visible: nothing is prepared behind a hidden one. */
function useWindowShown(): boolean {
  const [shown, setShown] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    const update = () => setShown(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return shown;
}

/**
 * The entry the stage prepares ahead (`entryToPrepare`): the card a press on
 * the task pointed at would show, or else `closeBringsUp`, prepared at its own
 * width once its thread history is read. Nothing is prepared behind a hidden
 * window or one left at rest, and preparing marks nothing read and changes no
 * rail.
 */
export function useEntryToPrepare(
  cards: readonly StackEntry[],
  closeBringsUp: StackEntry | undefined,
  shownId: string | undefined,
  facts: ViewFacts,
  opensMaximized: boolean,
): {
  next: StackEntry | undefined;
  /** Why `next` is not prepared, by its own nature or the window's. */
  refused: Unprepared | null;
  /** How `next` would sit on the stage, once that is known. */
  view: EntryView | undefined;
  warm: StackEntry | undefined;
  /** `next` waits until the shown entry's own moves are done. */
  waits: boolean;
  windowShown: boolean;
} {
  const threadsLoaded = useShellStore((s) => s.threadsLoaded);
  const loadThread = useShellStore((s) => s.loadThread);
  const windowShown = useWindowShown();
  const resting = useAtRest(PREPARED_REST_MS, PREPARED_ACTIVITY);
  const pointedId = usePointedCard();
  const { entry: next, waits } = entryToPrepare(
    pointedId === null ? undefined : cards.find((one) => one.id === pointedId),
    closeBringsUp,
    shownId,
  );
  const refused = next ? unpreparable(next, windowShown, resting) : null;
  // The conversation is no entry to prepare: it draws its rounds as it opens.
  const candidate = next && refused === null && !next.conversation ? next : undefined;
  const candidateId = candidate?.id;
  const replies = candidate !== undefined && cardTakesReplies(candidate);
  useEffect(() => {
    if (candidateId && replies) loadThread(candidateId);
  }, [candidateId, replies, loadThread]);
  const view =
    candidate && (!replies || threadsLoaded[candidate.id])
      ? entryView(candidate, undefined, facts, opensMaximized)
      : undefined;
  const warm = view && view.home !== "in-place" ? candidate : undefined;
  return { next, refused, view, warm, waits, windowShown };
}

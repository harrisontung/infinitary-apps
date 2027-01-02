import { type CardDraft, onlyWaiting } from "@shared/cardDrafts";
import type { WaitingElsewhere, WaitingPage, WaitingReader } from "@shared/filesWaiting";
import type { ThisMac } from "@shared/thisMac";
import { homeCardsOf } from "./predictedCards";
import type { ShellGet, ShellSet, ShellState } from "./store";

// The pictures and files that wait in the cards' reply fields
// (docs/card-authoring.md, "Files that wait elsewhere"): this page's own go
// to its program as counts, and those of every other page come with the
// cards' drafts.

/** This page, from its load to the next: what an earlier load held went with it. */
export const WAITING_PAGE = crypto.randomUUID();

/** What waits for one card on every page, with the card's opening it was said for. */
export type WaitingForCard = {
  lifecycle: string | undefined;
  waiting: readonly WaitingElsewhere[];
};

function pageOf(state: ShellState): { page: WaitingPage; openings: string } {
  const openings: unknown[] = [];
  const cards = homeCardsOf(state).flatMap((card) => {
    const pictures = state.replyImages[card.id]?.length ?? 0;
    const files =
      (state.replyFiles[card.id]?.length ?? 0) + (state.replyPastes[card.id]?.length ?? 0);
    if (pictures + files === 0) return [];
    openings.push([card.lifecycleId, card.ended !== undefined]);
    return [{ card: card.id, pictures, files }];
  });
  return { page: { page: WAITING_PAGE, cards }, openings: JSON.stringify(openings) };
}

/**
 * Tells this page's program what waits here as the counts change, and again
 * when a card that holds some opens anew or ends, since the first mate's
 * computer drops what waits for a card with the card's opening. Typing
 * changes neither, so it sends nothing.
 */
export function followFilesHere(
  get: ShellGet,
  subscribe: (listener: (state: ShellState, previous: ShellState) => void) => () => void,
): void {
  const tell = window.infinitary.cards.waitingHere;
  if (!tell) return;
  // A page starts with nothing in its fields, as its program takes it.
  let told = JSON.stringify({ page: { page: WAITING_PAGE, cards: [] }, openings: "[]" });
  const look = (state: ShellState) => {
    const now = pageOf(state);
    const said = JSON.stringify(now);
    if (said === told) return;
    told = said;
    // A refused tell misses nothing here: the other screens show no line, as before.
    void tell(now.page).catch(() => undefined);
  };
  look(get());
  subscribe((state, previous) => {
    if (
      state.replyImages !== previous.replyImages ||
      state.replyFiles !== previous.replyFiles ||
      state.replyPastes !== previous.replyPastes ||
      homeCardsOf(state) !== homeCardsOf(previous)
    )
      look(state);
  });
}

/** Keeps what the drafts say waits on the other pages, as they are read and as they change. */
export class FilesElsewhere {
  private frames = 0;
  private readonly heardAt = new Map<string, number>();

  constructor(private readonly set: ShellSet) {}

  /** A draft pushed: true when it holds more than what waits, so it is a draft to take too. */
  heard(draft: CardDraft): boolean {
    this.heardAt.set(draft.cardId, ++this.frames);
    this.set((s) => ({ waitingElsewhere: taken(s.waitingElsewhere, [draft]) }));
    return !onlyWaiting(draft);
  }

  /** Starts a read of every draft: what it answers takes the place of all this heard before it. */
  reading(): (drafts: readonly CardDraft[]) => CardDraft[] {
    const asked = this.frames;
    return (drafts) => {
      const newer = (cardId: string) => (this.heardAt.get(cardId) ?? 0) > asked;
      this.set((s) => ({
        waitingElsewhere: taken(
          Object.fromEntries(Object.entries(s.waitingElsewhere).filter(([id]) => newer(id))),
          drafts.filter((draft) => !newer(draft.cardId)),
        ),
      }));
      return drafts.filter((draft) => !onlyWaiting(draft));
    };
  }
}

function taken(
  held: Record<string, WaitingForCard>,
  drafts: readonly CardDraft[],
): Record<string, WaitingForCard> {
  const next = { ...held };
  for (const { cardId, lifecycle, waiting } of drafts) {
    if (waiting?.length) next[cardId] = { lifecycle, waiting };
    else delete next[cardId];
  }
  return next;
}

/** What waits elsewhere for a card's present opening; nothing for one the stack holds under another. */
export function waitingForCard(
  state: ShellState,
  cardId: string,
): readonly WaitingElsewhere[] | undefined {
  const held = state.waitingElsewhere[cardId];
  if (!held) return undefined;
  const card = homeCardsOf(state).find((listed) => listed.id === cardId);
  return card && card.lifecycleId === held.lifecycle ? held.waiting : undefined;
}

/** This page and its device, as the drafts name them; a view that knows no id of its own is no device there. */
export function waitingReader(thisMac: ThisMac | null): WaitingReader {
  return {
    page: WAITING_PAGE,
    device: thisMac?.role === "view" ? (thisMac.deviceId ?? "") : null,
  };
}

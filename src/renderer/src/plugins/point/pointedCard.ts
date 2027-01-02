import type { PanelRest } from "@shared/plugins/panelActionIds";
import { pageClock, REST_MS, type RestClock } from "@shared/plugins/restClock";
import { useEffect, useSyncExternalStore } from "react";

/**
 * The put-aside card of the one task a panel's page rests on
 * (`frameRealm/rowRest.ts`), which the stage prepares ahead of the press
 * that shows it (docs/renderer.md, "The card you point at"). One at a time:
 * the next rest replaces it. Host-owned view state, like the summary's
 * (./taskPeek.ts); it holds no card, only which.
 */
type Pointed = { cardId: string; frame: HTMLIFrameElement; by: NonNullable<PanelRest>["by"] };

export function createPointedCard(clock: RestClock = pageClock) {
  let pointed: Pointed | null = null;
  /** What a press under way was pointed at: the press lets go of its row before the card is shown. */
  let pressed: Pointed | null = null;
  /** What is rested on while that press is under way, prepared once it is done. */
  let next: Pointed | null = null;
  /** A pointer's rest told while what is around its page scrolls, until that has been still too. */
  let unsettled: Pointed | null = null;
  let stopSettling = () => {};
  /** When each scroller last scrolled: one beside the page says nothing of the one around it. */
  const scrolls = new WeakMap<Node, number>();
  const lastCarried = (frame: Node): number => {
    let last = Number.NEGATIVE_INFINITY;
    for (let at: Node | null = frame; at; at = at.parentNode)
      last = Math.max(last, scrolls.get(at) ?? last);
    return last;
  };
  const listeners = new Set<() => void>();

  const set = (to: Pointed | null) => {
    if (pointed === to) return;
    pointed = to;
    for (const listener of listeners) listener();
  };
  const take = (at: Pointed) => {
    // A new press goes ahead of the one under way; a mere rest waits for it.
    next = pressed !== null && pointed === pressed && at.by !== "press" ? at : null;
    if (next === null) set(at);
  };
  const forget = () => {
    stopSettling();
    unsettled = null;
  };
  const settle = (at: Pointed, wait: number) => {
    stopSettling();
    unsettled = at;
    stopSettling = clock.after(wait, () => {
      unsettled = null;
      take(at);
    });
  };
  const latest = (): Pointed | null => unsettled ?? next ?? pointed;
  const letGo = () => {
    forget();
    next = null;
    if (pressed === null || pointed !== pressed) set(null);
  };

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: (): string | null => pointed?.cardId ?? null,
    at: latest,
    /** `frame`'s page rests on a task whose put-aside card is `cardId`, or on none with one. */
    rest(
      frame: HTMLIFrameElement | null,
      cardId: string | null,
      by: Pointed["by"] = "pointer",
    ): void {
      if (cardId === null || frame === null) {
        if (latest()?.frame === frame) letGo();
        return;
      }
      forget();
      const at = { cardId, frame, by };
      const wait = by === "pointer" ? lastCarried(frame) + REST_MS - clock.now() : 0;
      if (wait > 0) settle(at, wait);
      else take(at);
    },
    /**
     * `frame`'s page points at a task whose put-aside card is `cardId()`, not yet
     * at rest: a rest that still waits for a scroll to end is over once that is another.
     */
    pointing(frame: HTMLIFrameElement | null, cardId: () => string | null): void {
      if (unsettled && unsettled.frame === frame && cardId() !== unsettled.cardId) forget();
    },
    /** `around` scrolled, carrying any page inside it under a still pointer, which that page cannot hear. */
    scrolled(around: Node): void {
      scrolls.set(around, clock.now());
      if (unsettled && around.contains(unsettled.frame)) settle(unsettled, REST_MS);
    },
    letGo,
    /**
     * Keeps the card a press was made on until `open` has shown it or refused
     * it, then takes what the page rests on by then.
     */
    async through<T>(open: () => Promise<T>): Promise<T> {
      const mine = pointed;
      pressed = mine;
      next = mine;
      try {
        return await open();
      } finally {
        if (pressed === mine) pressed = null;
        if (pointed === mine) {
          set(next);
          next = null;
        }
      }
    },
  };
}

export const pointedCard = createPointedCard();

export const usePointedCard = (): string | null =>
  useSyncExternalStore(pointedCard.subscribe, pointedCard.get, pointedCard.get);

/**
 * Tells what only the window hears of a page rested on: a scroll around its
 * frame, as the Tasks list's, starts the rest over. And lets go of what the
 * page can no longer let go of itself: its frame left
 * the window, or the pointer left the frame straight out of the window,
 * which macOS tells this page alone (INF-702). A button held down keeps the
 * pointer with the page, so its own release decides.
 */
export function useFollowPointedCard(): void {
  const cardId = usePointedCard();
  useEffect(() => {
    const onScroll = (event: Event) => pointedCard.scrolled(event.target as Node);
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", onScroll, { capture: true });
  }, []);
  useEffect(() => {
    if (cardId === null) return;
    const offPage = (target: EventTarget | null) => {
      const at = pointedCard.at();
      if (at?.by === "pointer" && target !== at.frame) pointedCard.letGo();
    };
    const onMove = (event: PointerEvent) => offPage(event.target);
    const onLeave = () => offPage(null);
    const gone = new MutationObserver(() => {
      if (pointedCard.at()?.frame.isConnected === false) pointedCard.letGo();
    });
    gone.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("pointerleave", onLeave);
    return () => {
      gone.disconnect();
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerleave", onLeave);
    };
  }, [cardId]);
}

import { subscribeCardStage } from "../app/cardStage";
import { useShellStore } from "../app/store";
import { barRooms, pageMoved } from "../design/cards/phoneCard";
import { PhoneChrome, type Pin } from "./phoneChrome";
import { usePhoneStore } from "./phoneStore";

/**
 * Reading a card nearly full screen on the phone layout (docs/browser-door.md,
 * "On a phone's screen"): hears the shown card's scroller and every signal that
 * brings the bars back, asks the one rule (`./phoneChrome.ts`), and says the
 * answer on the document, where phone.css ("Reading") moves the bars and the
 * card's edges. The card's scroller stands under both bars from the start and
 * is never scrolled or resized here, so the words keep their place and a
 * coasting scroll runs on.
 */

/** A speed is measured over at least this long, and at most this far back, ms. */
const SPEED_MS = 24;
const SPEED_BACK_MS = 100;
/** With no `scrollend` of its own, a browser's scroll is over after this long without one, ms. */
const REST_MS = 150;

const SHOWN = '[data-card-layer] [data-stage-entry="shown"]';

const chrome = new PhoneChrome();

/** Says the rule's answer on the document. */
function tell(): void {
  const root = document.documentElement;
  root.toggleAttribute("data-phone-reading", chrome.hidden);
  root.toggleAttribute("data-phone-riding", chrome.hidden && chrome.riding);
  root.toggleAttribute("data-phone-bar-stays", chrome.barHeld);
}

/** Holds every bar shown while `on`: a live call, Undo, or a field being typed in. */
export function holdBars(pin: Pin, on: boolean): void {
  chrome.pin(pin, on);
  tell();
}

/** The line about reaching the first mate's computer comes or goes: the top bar stays while it shows. */
export function holdTopBar(on: boolean): void {
  chrome.reach(on);
  tell();
}

/** Brings every bar back: something on them changed and is to be seen. */
export function showBars(): void {
  chrome.show();
  tell();
}

const STAYING_FOOTER = "[data-card-foot]:not([data-card-foot-follows])";

/** The footer that stays at the card's foot, px; 0 while it follows the words or the card has none. */
function stayingFooter(words: HTMLElement): number {
  const footer = words.querySelector<HTMLElement>(`:scope > ${STAYING_FOOTER}`);
  return footer?.offsetHeight ?? 0;
}

const isField = (at: Element | null): boolean =>
  at instanceof HTMLTextAreaElement || at instanceof HTMLInputElement;

const CONTROL = "a, button, input, textarea, select, [role=button], [tabindex]";

/** Whether focus reached something to press or type in, never a place only read: the stage, a card or its page. */
function isControl(at: EventTarget | null): at is HTMLElement {
  return (
    at instanceof HTMLElement &&
    at.tabIndex >= 0 &&
    !(at instanceof HTMLIFrameElement) &&
    !at.matches("[data-card-body], [data-stage], [data-stage-entry]")
  );
}

/** Follows the shown card's reading while the phone layout stands. */
export function followReading(): () => void {
  const root = document.documentElement;
  const quit = new AbortController();
  const { signal } = quit;
  const rests = "onscrollend" in window;
  let words: HTMLElement | null = null;
  let samples: { time: number; at: number }[] = [];
  let resting: number | undefined;
  /** Where the words stood at the last scroll heard. */
  let stood = 0;
  /**
   * What the scroll a browser makes for focus in the card comes to, which it makes before or after it says so:
   * the words go back where they stood for a hidden footer that stays, or the move counts as the page's own.
   */
  let focusing: "back" | "counted" | null = null;

  const changed = () => {
    words = null;
    samples = [];
    chrome.cardChanged();
    tell();
  };
  const rested = () => {
    chrome.rested();
    tell();
  };
  /** The scroller's distances from its two ends, which the card's edges and the bottom bar move with. */
  const ends = (at: number, left: number, zone: number) => {
    const say = (name: string, value: number) => {
      const next = `${Math.round(value * 100) / 100}px`;
      if (root.style.getPropertyValue(name) !== next) root.style.setProperty(name, next);
    };
    const { top, foot } = words ? barRooms(words) : { top: 0, foot: 0 };
    say("--bars-lift", Math.min(Math.max(0, at), top));
    // The bottom bar also slides over the phone's own foot, which the card's room leaves out.
    say("--bars-ride", Math.min(Math.max(0, left), Math.max(zone, foot + window.innerHeight)));
  };
  const speedAt = (time: number, at: number): number | undefined => {
    samples = samples.filter((sample) => time - sample.time <= SPEED_BACK_MS);
    const from = samples.findLast((sample) => time - sample.time >= SPEED_MS);
    samples.push({ time, at });
    return from ? ((at - from.at) / (time - from.time)) * 1000 : undefined;
  };

  const scrolled = (event: Event) => {
    const at = event.target;
    if (!(at instanceof HTMLElement) || !at.hasAttribute("data-card-whole") || !at.closest(SHOWN))
      return;
    if (at !== words) {
      changed();
      words = at;
    }
    const forFocus = focusing !== null;
    if (focusing === "back") at.scrollTop = stood;
    focusing = null;
    if (pageMoved(at) || forFocus) {
      samples = [];
      chrome.rebase();
    }
    const top = at.scrollTop;
    stood = top;
    const travel = at.scrollHeight - at.clientHeight;
    const zone = barRooms(at).foot + stayingFooter(at);
    ends(top, travel - top, zone);
    chrome.scrolled({ at: top, travel, zone, speed: speedAt(event.timeStamp, top) });
    tell();
    if (rests) return;
    window.clearTimeout(resting);
    resting = window.setTimeout(rested, REST_MS);
  };

  const typing = () => holdBars("typing", isField(document.activeElement));
  const focused = (event: FocusEvent) => {
    const at = event.target;
    if (isControl(at)) {
      if (words?.contains(at)) {
        focusing = chrome.hidden && at.closest(STAYING_FOOTER) ? "back" : "counted";
        if (focusing === "back") words.scrollTop = stood;
        // A browser that did not scroll for the focus owes no scroll event.
        requestAnimationFrame(() => {
          if (words === null || Math.abs(words.scrollTop - stood) < 1) focusing = null;
        });
      }
      showBars();
    }
    typing();
  };
  const tapped = (event: MouseEvent) => {
    if (!chrome.hidden || !(event.target instanceof Element)) return;
    const head = event.target.closest("[data-card-head]");
    const control = event.target.closest(CONTROL);
    if (head && !(control && head.contains(control))) showBars();
  };
  let size = `${window.innerWidth} ${window.innerHeight}`;
  const resized = () => {
    const next = `${window.innerWidth} ${window.innerHeight}`;
    if (next === size) return;
    size = next;
    showBars();
  };
  const forward = () => {
    if (document.visibilityState === "visible") showBars();
  };

  window.addEventListener("scroll", scrolled, { capture: true, passive: true, signal });
  if (rests)
    window.addEventListener(
      "scrollend",
      (event) => {
        if (event.target === words) rested();
      },
      { capture: true, passive: true, signal },
    );
  document.addEventListener("focusin", focused, { signal });
  document.addEventListener("focusout", () => queueMicrotask(typing), { signal });
  document.addEventListener("click", tapped, { signal });
  window.addEventListener("resize", resized, { signal });
  window.addEventListener("pageshow", showBars, { signal });
  document.addEventListener("visibilitychange", forward, { signal });

  const stage = subscribeCardStage(changed);
  const pages = usePhoneStore.subscribe(showBars);
  const view = useShellStore.subscribe((now, before) => {
    if (now.view !== before.view) showBars();
  });
  tell();
  return () => {
    quit.abort();
    window.clearTimeout(resting);
    stage();
    pages();
    view();
    changed();
    for (const name of ["data-phone-reading", "data-phone-riding", "data-phone-bar-stays"])
      root.removeAttribute(name);
    root.style.removeProperty("--bars-lift");
    root.style.removeProperty("--bars-ride");
  };
}

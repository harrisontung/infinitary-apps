import { useEffect, useState } from "react";
import { pressNotice } from "../presses";

/**
 * How long the captain may leave the window untouched before the stage lets
 * its prepared card go: a prepared page is a renderer process held for a
 * card nobody may open (docs/renderer.md, "Held preparation").
 */
export const PREPARED_REST_MS = 60_000;

/** A panel's page says a person's pointer or key came to rest on a task (`restOnTask`, plugins/panelPoint.ts). */
export const PAGE_RESTED = "infinitary-page-rested";

/**
 * What counts as the captain using the window again. The page hears none of
 * these inside a card's frame: a press there counts through the frame's own
 * `pressed` notice (../presses), and a wheel over a card's body as the scroll
 * of the card's own scroller, which a capture listener on the window hears.
 */
export const ACTIVITY_EVENTS = [
  "pointerdown",
  "pointermove",
  "keydown",
  "wheel",
  "scroll",
  "focus",
] as const;

/**
 * What wakes the stage's prepared card: a rest made by hand on a panel's task
 * too, since that card may be the one to prepare. The panels' own rest leaves
 * it out: pointing at a task brings back no hidden panel's page.
 */
export const PREPARED_ACTIVITY: readonly string[] = [...ACTIVITY_EVENTS, PAGE_RESTED];

export type Clock = {
  now: () => number;
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (timer: unknown) => void;
};

export const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/**
 * Tells `onChange` when `target` has seen none of `activity` for `ms`, and again
 * when activity returns. Activity while awake only moves a timestamp: one
 * timer, re-armed for the time left when it fires, so a moving pointer
 * schedules nothing. Returns the way to stop watching.
 */
export function watchRest(
  target: EventTarget,
  ms: number,
  onChange: (resting: boolean) => void,
  clock: Clock = realClock,
  activity: readonly string[] = ACTIVITY_EVENTS,
): () => void {
  let last = clock.now();
  let resting = false;
  let timer: unknown;
  const arm = (wait: number) => {
    timer = clock.setTimeout(check, wait);
  };
  const check = () => {
    const quiet = clock.now() - last;
    if (quiet < ms) return arm(ms - quiet);
    timer = undefined;
    resting = true;
    onChange(true);
  };
  const active = () => {
    last = clock.now();
    if (!resting) return;
    resting = false;
    onChange(false);
    arm(ms);
  };
  const notice = (event: Event) => {
    if (pressNotice(event as MessageEvent)) active();
  };
  for (const name of activity)
    target.addEventListener(name, active, { capture: true, passive: true });
  target.addEventListener("message", notice);
  arm(ms);
  return () => {
    if (timer !== undefined) clock.clearTimeout(timer);
    for (const name of activity) target.removeEventListener(name, active, { capture: true });
    target.removeEventListener("message", notice);
  };
}

/** Whether the window has gone `ms` without the captain touching it. */
export function useAtRest(ms: number, activity: readonly string[] = ACTIVITY_EVENTS): boolean {
  const [resting, setResting] = useState(false);
  useEffect(() => watchRest(window, ms, setResting, realClock, activity), [ms, activity]);
  return resting;
}

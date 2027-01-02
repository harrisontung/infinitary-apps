import { expect, test } from "vitest";
import { PhoneChrome, type Reading } from "./phoneChrome";

/**
 * From INF-24186's approved plan, part "bars-step-aside": the paired page
 * steps its bars aside by the phone apps' one rule (docs/ios.md, "Reading a
 * card nearly full screen"). The bounded checks are the apps' own
 * (`PhoneChromeTests.swift`) for a page that never moves the words' place.
 * Failure: bars that hide without 40 px of unbroken reading, on a short card
 * or under a pin, or that stay away after 24 px up, at the top or at rest at
 * the end.
 */

/** The last stretch the bottom bar rides in over, px: with a footer that stays, and alone. */
const ZONE = 171;
const BAR_ZONE = 60;
const STEPS = [3, 12, 24, 40, 64].flatMap((step) => [step, -step]);
const LONG = 2600;

const read = (at: number, travel = LONG, more: Partial<Reading> = {}): Reading => ({
  at,
  travel,
  zone: ZONE,
  ...more,
});

/** Runs `each` over every trace of 1 to `longest` steps, and answers how many there were. */
function everyTrace(longest: number, each: (trace: readonly number[]) => void): number {
  let count = 0;
  const grow = (trace: readonly number[]) => {
    for (const step of STEPS) {
      const next = [...trace, step];
      count += 1;
      each(next);
      if (next.length < longest) grow(next);
    }
  };
  grow([]);
  return count;
}

/** Told only when it fails: an assertion a step would take minutes over every trace. */
function must(holds: boolean, words: () => string): void {
  if (!holds) throw new Error(words());
}

/** Formal verification, bounded check: every trace of 1 to 5 steps, from three places, over five lengths of card and both end stretches. */
test("the bars hide only while a long card is read on, and come back", { timeout: 60_000 }, () => {
  let traces = 0;
  for (const [travel, zone] of [60, 119, 120, 300, LONG].flatMap((each) => [
    [each, ZONE] as const,
    [each, BAR_ZONE] as const,
  ]))
    for (const start of [0, travel / 2, Math.max(0, travel - 30)])
      traces += everyTrace(5, (trace) => {
        const chrome = new PhoneChrome();
        let at = start;
        let down = 0;
        let up = 0;
        const name = () => `${travel} px over ${zone} from ${start}, ${trace.join(" ")}, at ${at}`;
        chrome.scrolled(read(at, travel, { zone }));
        for (const step of trace) {
          const before = at;
          const was = chrome.hidden;
          at = Math.min(Math.max(at + step, 0), travel);
          const moved = at - before;
          if (moved > 0) {
            down += moved;
            up = 0;
          } else if (moved < 0) {
            up -= moved;
            down = 0;
          }
          chrome.scrolled(read(at, travel, { zone }));
          const now = chrome.hidden;
          must(!now || travel >= 120, () => `${name()}: a short card hid them`);
          must(!now || at > 8, () => `${name()}: hidden at the top`);
          must(!now || was || down >= 40, () => `${name()}: hid after ${down} down`);
          must(!was || !now || up < 24, () => `${name()}: stayed away after ${up} up`);
          const due = down >= 40 && travel >= 120 && at > 8 && travel - at > zone;
          must(now || was || !due, () => `${name()}: stayed after ${down} down`);
          if (now !== was) {
            down = 0;
            up = 0;
          }
        }
        const away = chrome.hidden && travel - at >= zone;
        chrome.rested();
        must(chrome.hidden === away, () => `${name()}: wrong at rest`);
      });
  expect(traces).toBe(5 * 2 * 3 * (10 + 100 + 1_000 + 10_000 + 100_000));
});

/** Formal verification, bounded check: every trace of 1 to 4 steps from the top and the middle, under each pin. */
test("a live call, Undo or a field being typed in holds every bar", () => {
  let traces = 0;
  for (const pin of ["call", "undo", "typing"] as const)
    for (const start of [0, LONG / 2])
      traces += everyTrace(4, (trace) => {
        const chrome = new PhoneChrome();
        chrome.pin(pin, true);
        let at = start;
        chrome.scrolled(read(at));
        for (const step of trace) {
          at = Math.max(0, at + step);
          chrome.scrolled(read(at));
          must(!chrome.hidden, () => `${pin} from ${start}, ${trace.join(" ")}`);
        }
      });
  expect(traces).toBe(3 * 2 * (10 + 100 + 1_000 + 10_000));
});

const reading = (chrome = new PhoneChrome()): PhoneChrome => {
  chrome.scrolled(read(0));
  chrome.scrolled(read(100));
  return chrome;
};

test("each limit is the phone apps' own", () => {
  const edge = (from: number, to: number) => {
    const chrome = new PhoneChrome();
    chrome.scrolled(read(from));
    chrome.scrolled(read(to));
    return chrome.hidden;
  };
  expect([edge(500, 539), edge(500, 540)]).toEqual([false, true]);
  const up = (by: number, speed?: number) => {
    const chrome = new PhoneChrome();
    chrome.scrolled(read(500));
    chrome.scrolled(read(600));
    chrome.scrolled(read(600 - by, LONG, { speed }));
    return chrome.hidden;
  };
  expect([up(23), up(24)]).toEqual([true, false]);
  expect([up(4, -599), up(4, -600)]).toEqual([true, false]);
});

test("a spring back from past the end or the top is no scroll", () => {
  const chrome = new PhoneChrome();
  const travel = 1767;
  for (const at of [1172, 1239, 1491, 1695, 1744, 1774, 1797, 1781, 1768])
    chrome.scrolled(read(at, travel, { zone: 90 }));
  // Its spring back runs faster than a flick up.
  for (const past of [188, 174, 150, 125])
    chrome.scrolled(read(travel + past, travel, { zone: 90, speed: -760 }));
  expect(chrome.hidden).toBe(true);
  chrome.rested();
  expect(chrome.hidden).toBe(false);

  const top = new PhoneChrome();
  for (const at of [0, -34, -20, 0, 30]) top.scrolled(read(at));
  expect(top.hidden).toBe(false);
});

test("the signals bring the bars back, and the reach line keeps the top one", () => {
  for (const signal of [
    (chrome: PhoneChrome) => chrome.show(),
    (chrome: PhoneChrome) => chrome.cardChanged(),
    (chrome: PhoneChrome) => chrome.pin("call", true),
    (chrome: PhoneChrome) => chrome.reach(true),
  ]) {
    const chrome = reading();
    expect(chrome.hidden).toBe(true);
    signal(chrome);
    expect(chrome.hidden).toBe(false);
  }
  const held = new PhoneChrome();
  held.reach(true);
  reading(held);
  expect([held.hidden, held.barHeld]).toEqual([true, true]);

  // The page's own move of the words is no travel.
  const placed = new PhoneChrome();
  placed.scrolled(read(0));
  placed.rebase();
  placed.scrolled(read(900));
  expect(placed.hidden).toBe(false);
});

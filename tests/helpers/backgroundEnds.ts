/**
 * The shared harnesses' wait for the work the core started without waiting
 * for it (docs/background-work.md): before a case goes on over a core, and
 * when it ends. A case about that overlap says so with
 * `overlapsBackgroundWork`.
 */
import { afterAll, onTestFinished, TestRunner } from "vitest";
import { background, type Running } from "../../src/core/background";
import { unitLoadClock } from "./budgets";

/** Taken as this loads, since a case's fake clock would never end the wait. */
const realSetTimeout = setTimeout;
const realClearTimeout = clearTimeout;

/** Far over any work seen here, and counted as the worker's other limits are (`unitLoadClock`). */
const LIMIT_MS = 20_000;

/** The limit for a hook that waits, so the wait ends first and names what it waited for. */
export const BACKGROUND_HOOK_MS = 30_000;

/** Calls `fail` once `limitMs` ran out, on the worker's load clock where it keeps one; answers how to cancel. */
function limit(fail: () => void, limitMs: number): () => void {
  const clock = unitLoadClock();
  if (clock) {
    const timer = clock.timer(fail, clock.now() + limitMs);
    return () => timer.cancel();
  }
  const timer = realSetTimeout(fail, limitMs);
  return () => realClearTimeout(timer);
}

/** Work a wait gave up on or a case let run on purpose: a shared worker's later files wait for none of it. */
const letGo = new WeakSet<Running>();
const overlapping = new WeakSet<object>();
let fileOverlaps = false;

/**
 * The way out of the wait, for a case about work that overlaps it, and why.
 * Called outside a case, it holds for the whole file.
 */
export function overlapsBackgroundWork(_why: string): void {
  const test = TestRunner.getCurrentTest();
  if (test) {
    overlapping.add(test);
    return;
  }
  fileOverlaps = true;
  afterAll(() => {
    fileOverlaps = false;
  });
}

/** Lets go of what an earlier file of a shared worker left running: a file waits for its own work alone. */
export function letGoOfEarlierWork(): void {
  for (const piece of background.running()) letGo.add(piece);
}

const left = () => background.running().filter((piece) => !letGo.has(piece));

/** Resolves once no work the core started is running; rejects naming what has not ended within `limitMs`. */
export async function backgroundEnded(limitMs = LIMIT_MS): Promise<void> {
  const test = TestRunner.getCurrentTest();
  if (fileOverlaps || (test && overlapping.has(test))) {
    for (const piece of left()) letGo.add(piece);
    return;
  }
  let over = false;
  let cancel = () => {};
  const ranOut = new Promise<void>((resolve) => {
    cancel = limit(() => {
      over = true;
      resolve();
    }, limitMs);
  });
  try {
    for (let pieces = left(); pieces.length > 0; pieces = left()) {
      await Promise.race([ranOut, Promise.all(pieces.map(({ ended }) => ended))]);
      if (!over) continue;
      const names = [...new Set(left().map(({ name }) => name))];
      for (const piece of left()) letGo.add(piece);
      if (names.length === 0) return;
      throw new Error(
        `work the core started had not ended after ${limitMs} ms: ${names.join(", ")}. End it in the case, or say why it overlaps with overlapsBackgroundWork (docs/background-work.md)`,
      );
    }
  } finally {
    cancel();
  }
}

const ending = new WeakSet<object>();

/** Holds the end of the running case until the work the core started in it has ended. */
export function backgroundEndsWithTheCase(): void {
  const test = TestRunner.getCurrentTest();
  if (!test || ending.has(test)) return;
  ending.add(test);
  onTestFinished(() => backgroundEnded(), BACKGROUND_HOOK_MS);
}

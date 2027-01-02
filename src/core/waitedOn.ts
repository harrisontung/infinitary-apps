import { AsyncLocalStorage } from "node:async_hooks";

/**
 * What the running command waits on, for the one log line a slow command
 * leaves (docs/firstmate-runaway-hardening.md, "A command that does not
 * answer"). Each part that can wait - a Git program, a host's answer,
 * another computer, a lock, a running turn - names its wait where it waits,
 * and the command that started it reads the longest. Nobody passes anything
 * along: the wait finds its command through the async context.
 */
type Waits = {
  longest?: { words: string; ms: number };
  open: Set<{ words: string; since: number }>;
};

const waits = new AsyncLocalStorage<Waits>();

/** A command or saved ask slower than this is logged with what it waited on. */
export const SLOW_COMMAND_MS = 5_000;

function longer(one: Waits["longest"], words: string, ms: number): Waits["longest"] {
  return one && one.ms >= ms ? one : { words, ms };
}

/** Runs `work` as a wait on what `words` names, for the command it belongs to, if any. */
export function waitingOn<T>(words: string, work: () => Promise<T>): Promise<T> {
  const mine = waits.getStore();
  return mine ? noted(mine, words, work) : work();
}

async function noted<T>(mine: Waits, words: string, work: () => Promise<T>): Promise<T> {
  const wait = { words, since: performance.now() };
  mine.open.add(wait);
  try {
    return await work();
  } finally {
    mine.open.delete(wait);
    mine.longest = longer(mine.longest, words, performance.now() - wait.since);
  }
}

/** Runs one command with a note of its own of what it waits on; `waited` names the longest wait so far. */
export function noting<T>(work: () => Promise<T>): {
  done: Promise<T>;
  waited: () => string | undefined;
} {
  const mine: Waits = { open: new Set() };
  const done = waits.run(mine, work);
  return {
    done,
    waited: () => {
      const now = performance.now();
      let longest = mine.longest;
      for (const wait of mine.open) longest = longer(longest, wait.words, now - wait.since);
      return longest?.words;
    },
  };
}

/** The one log line of a command or saved ask that took over `SLOW_COMMAND_MS`. */
export function logSlow(name: string, ms: number, waited: string | undefined): void {
  if (ms <= SLOW_COMMAND_MS) return;
  console.info(
    `[firstmate] ${name} took ${Math.round(ms / 1000)} seconds, waiting on ${waited ?? "nothing it named"}`,
  );
}

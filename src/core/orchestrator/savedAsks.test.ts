import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";
import { effectTook } from "../askEffect";
import type { BoundTool, FirstStep, SavedAskKind, ToolOutput } from "../session/tools";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../storage/inboxStore";
import { SettingsStore } from "../storage/settingsStore";
import { commandStore } from "./commandWaits";
import type { SavedTurn } from "./firstmateTurn";
import type { SavedAsk } from "./savedAskRecord";
import { SavedAsks } from "./savedAsks";

// The rules of docs/firstmate-runaway-hardening.md, "A command that saves
// first", checked in every order of what can happen around saved asks, on the
// real owner, settings and inbox:
// - each saved ask takes effect at most once;
// - each ends as done, or as told to the first mate once, and never both untold and undone;
// - a restart at any point changes neither;
// - asks on one task are carried out one at a time, in the order given;
// - nothing of an ask made before a purge is told after it.

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/**
 * What can happen: a review is asked on task a (`ask`), its close (`close`), a
 * review on task b (`other`); the oldest ask being carried out takes its
 * effect (`effect`), then succeeds (`done`), or refuses (`refuse`); the app
 * closes and opens again; the captain purges.
 */
const EVENTS = ["ask", "close", "other", "effect", "done", "refuse", "restart", "purge"] as const;
type Event = (typeof EVENTS)[number];
const DEPTH = 4;

const flush = () => vi.advanceTimersByTimeAsync(0);

type Params = { on: string; kind: SavedAskKind; nth: number };

async function play(events: readonly Event[]): Promise<string[]> {
  const faults: string[] = [];
  const db = freshDatabase();
  const inbox = new InboxStore(db);
  const settings = new SettingsStore(db);

  /** Every ask given, by its number: what the world saw of it. */
  type Ask = Params & {
    saved: boolean;
    effects: number;
    told: number;
    plain: number;
    purged: boolean;
  };
  const asks: Ask[] = [];
  /** What the app is carrying out now, across this run of it. */
  type Run = {
    at: number;
    /** Whether this run made its effect: run again, a command makes it again. */
    made: boolean;
    effect: () => void;
    settle: (output: ToolOutput | Error) => void;
  };
  let running: Run[] = [];

  const start = () => {
    let closed = false;
    const mine: Run[] = [];
    running = mine;
    const carry = (ask: SavedAsk): Promise<ToolOutput> => {
      const at = (ask.params as Params).nth;
      const given = asks[at] as Ask;
      for (const run of mine)
        if (asks[run.at]?.on === given.on) faults.push(`ask ${at} ran beside ask ${run.at}`);
      const ahead = asks.findIndex(
        (each, n) => n < at && each.on === given.on && each.saved && !ended(each),
      );
      if (ahead !== -1) faults.push(`ask ${at} ran before ask ${ahead}`);
      return new Promise((resolve, reject) => {
        const run: Run = {
          at,
          made: false,
          effect: () =>
            // As each real effect does: its own write marks the ask, and a closed app writes nothing.
            void inbox.transaction(() => {
              if (closed) return;
              given.effects += 1;
              effectTook(given.kind === "close" ? "close" : "file", given.on);
            }),
          settle: (output) => {
            mine.splice(mine.indexOf(run), 1);
            if (output instanceof Error) reject(output);
            else resolve(output);
          },
        };
        // The effect is made in the ask's own async work.
        const inside = run.effect;
        let make = () => {};
        void new Promise<void>((go) => {
          make = go;
        }).then(inside);
        run.effect = () => {
          run.made = true;
          make();
        };
        mine.push(run);
      });
    };
    const owner = new SavedAsks({
      now: () => Date.now(),
      disposed: () => closed,
      heldTurn: () => ({}) as SavedTurn,
      asksOf: () => [],
      store: () => ({
        saved: () => settings.getFirstmateSavedAsks(),
        save: (saved) => settings.setFirstmateSavedAsks(saved),
        queue: (facts, alongside) => commandStore(settings, inbox).queue(facts, alongside),
      }),
      onDisk: async () => {},
      steps: () => ({
        first: () => ({ step: undefined, input: {} }),
        carry,
        resumed: (ask) => {
          const given = asks[(ask.params as Params).nth] as Ask;
          given.plain += 1;
          return { text: "", plain: true };
        },
      }),
      nameOf: (on) => ("task" in on ? on.task : on.project),
      notDone: () => {},
      changed: () => {},
      drain: () => {},
    });
    owner.resume();
    const tool = owner.first(
      { name: "act", run: async () => ({ text: "in place" }) } as unknown as BoundTool,
      {
        first: (params) => {
          const { on, kind } = params as Params;
          return {
            step: { save: { on: { task: on }, kind } } satisfies FirstStep,
            input: params as Record<string, unknown>,
          };
        },
        carry,
        resumed: () => ({ text: "", plain: true }),
      },
    );
    return { tool, owner, close: () => (closed = true) };
  };

  const ended = (ask: Ask) =>
    !settings.getFirstmateSavedAsks().some(({ params }) => (params as Params).nth === ask.nth);
  let app = start();

  const give = async (on: string, kind: SavedAskKind) => {
    const nth = asks.length;
    const before = settings.getFirstmateSavedAsks().length;
    asks.push({ on, kind, nth, saved: false, effects: 0, told: 0, plain: 0, purged: false });
    const { text } = await app.tool.run({ on, kind, nth });
    (asks[nth] as Ask).saved = settings.getFirstmateSavedAsks().length > before;
    if (!(asks[nth] as Ask).saved && !text.startsWith("Nothing new was saved"))
      faults.push(`ask ${nth} was neither saved nor answered: ${text}`);
  };
  const read = () => {
    for (const row of inbox.pending(FIRSTMATE_RECIPIENT)) {
      if (row.facts?.kind !== "command-answered") continue;
      inbox.markDelivered([row.id]);
      const at = Number(/ask (\d+)/.exec(row.facts.answer ?? "")?.[1]);
      const ask = asks[at];
      if (!ask) faults.push(`an unknown end was told: ${row.facts.answer}`);
      else {
        if (ask.purged) faults.push(`ask ${at} was told after the purge`);
        ask.told += 1;
      }
    }
  };
  const settle = async (run: Run, output: ToolOutput | Error) => {
    if (!(output instanceof Error) && output.plain) (asks[run.at] as Ask).plain += 1;
    run.settle(output);
    await flush();
    read();
  };

  for (const event of events) {
    const run = running[0];
    if (event === "ask") await give("a", "review");
    else if (event === "close") await give("a", "close");
    else if (event === "other") await give("b", "review");
    else if (event === "effect") {
      if (!run || run.made) return faults;
      run.effect();
    } else if (event === "done") {
      // A command answers plain success only once its effect is made.
      if (!run?.made) return faults;
      await settle(run, { text: `ask ${run.at} done`, plain: true });
    } else if (event === "refuse") {
      if (!run) return faults;
      await settle(run, new Error(`ask ${run.at} refused`));
    } else if (event === "purge") {
      for (const ask of asks) ask.purged = true;
      app.owner.forgetAll();
      inbox.deleteFor(FIRSTMATE_RECIPIENT);
    } else {
      app.close();
      await flush();
      vi.clearAllTimers();
      app = start();
    }
    await flush();
  }
  // Everything still under way goes on to its end.
  for (let left = 20; running.length > 0 && left > 0; left -= 1) {
    const run = running[0] as Run;
    if (!run.made) run.effect();
    await flush();
    await settle(run, { text: `ask ${run.at} done`, plain: true });
  }
  read();
  for (const [at, ask] of asks.entries()) {
    if (ask.effects > 1) faults.push(`ask ${at} took effect ${ask.effects} times`);
    if (!ask.saved && ask.effects > 0) faults.push(`ask ${at} ran without being saved`);
    if (!ask.saved || ask.purged) continue;
    if (ask.told + ask.plain !== 1)
      faults.push(`ask ${at} ended ${ask.plain} times done and ${ask.told} times told`);
    if (ask.plain > 0 && ask.effects !== 1) faults.push(`ask ${at} ended done without its effect`);
  }
  if (settings.getFirstmateSavedAsks().length > 0) faults.push("an ended ask stayed saved");
  return faults;
}

function* orders(depth: number): Generator<Event[]> {
  if (depth === 0) {
    yield [];
    return;
  }
  for (const rest of orders(depth - 1)) for (const event of EVENTS) yield [...rest, event];
}

it(`each saved ask takes effect at most once and ends done or told, in every order of ${DEPTH} events after the first ask`, async () => {
  const broken: string[] = [];
  let played = 0;
  for (const order of orders(DEPTH)) {
    const faults = await play(["ask", ...order]);
    vi.clearAllTimers();
    if (played % 32 === 0) await freeSpentMemory();
    played += 1;
    if (faults.length > 0) broken.push(`${order.join(" ")}: ${faults.join("; ")}`);
  }
  expect(broken.slice(0, 5)).toEqual([]);
  expect(played).toBe(EVENTS.length ** DEPTH);
}, 240_000);

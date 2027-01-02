import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Card } from "@shared/cards";
import type { CrewTranscript } from "@shared/crewTranscript";
import type { LastTurn } from "@shared/lastTurn";
import type { TaskView } from "@shared/tasks";
import { describe, expect, it } from "vitest";
import {
  type HomeLists,
  type Press,
  type PressEvent,
  type Reading,
  stepLedger,
} from "./pressLedger";

/**
 * Intent: the ask "when i use my macbook to control my first mate on mac mini and i'm on a slow
 * network, almost every action i take has a delay", and its approved plan's one fixture for what
 * becomes of a press, so the window and both phones cannot drift. The iPhone's
 * PhoneIntentFixtureTests.swift and Android's PhoneIntentFixtureTest.kt replay the same `settles`.
 */
type Entry = { of: string; with?: Record<string, unknown> };
type Step = { pending?: string[]; told?: string[] } & (
  | { do: "press"; press: string; intent: Press["intent"] }
  | { do: "accept" | "refuse" | "lose"; press: string }
  | { do: "wait"; press: string }
  | { do: "open"; task: string }
  | { do: "close"; task: string }
  | ({ do: "see"; read: "push" | "after" | "replayed" } & Seen)
);
type Seen = {
  cards?: Entry[];
  thread?: string;
  messages?: string[];
  crew?: string;
  lines?: string[];
  turn?: LastTurn;
  board?: Entry | { without: string };
  record?: Entry;
};
const fixture = JSON.parse(
  readFileSync(
    resolve(
      __dirname,
      "../../../../ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/Fixtures/PhoneIntents.json",
    ),
    "utf8",
  ),
) as {
  home: Card[];
  turns: { home: LastTurn };
  tasks: { at: number; home: TaskView[] };
  settles: { cases: { name: string; steps: Step[] }[] };
};

const from = <T extends { id: string }>(home: readonly T[], { of, with: fields }: Entry): T => {
  const held = home.find(({ id }) => id === of);
  if (!held) throw new Error(`The fixture's home holds no ${of}`);
  return { ...held, ...fields };
};

/** What the window holds: each task's row, and its record while that is open. */
class Window {
  private readonly rows = new Map<string, TaskView>();
  private readonly records = new Map<string, TaskView>();
  private lists: Omit<HomeLists, "tasks"> = {
    cards: fixture.home,
    threads: {},
    turn: fixture.turns.home,
    crew: {},
  };

  get home(): HomeLists {
    const ids = new Set([...this.rows.keys(), ...this.records.keys()]);
    const readings = (id: string) =>
      [this.rows.get(id), this.records.get(id)].filter((task) => task !== undefined);
    return {
      ...this.lists,
      tasks: Object.fromEntries([...ids].map((id) => [id, readings(id)])),
    };
  }

  /** The home's lists with an answer's own words for its task, and no older place of that task beside them. */
  answered(seen: Seen): HomeLists {
    const entry = seen.board && "without" in seen.board ? undefined : (seen.board ?? seen.record);
    if (!entry) return this.home;
    const answer = from(fixture.tasks.home, entry);
    return { ...this.home, tasks: { ...this.home.tasks, [entry.of]: [answer] } };
  }

  closed(task: string): void {
    this.records.delete(task);
  }

  /** Takes a reading in, and says what it is a reading of. */
  see(seen: Seen): Reading["of"] {
    if (seen.cards) {
      this.lists = { ...this.lists, cards: seen.cards.map((entry) => from(fixture.home, entry)) };
      return "cards";
    }
    if (seen.thread) {
      const words = (seen.messages ?? []).map((text, n) => ({
        id: n + 1,
        cardId: seen.thread as string,
        who: "captain" as const,
        text,
        at: fixture.tasks.at,
      }));
      this.lists = { ...this.lists, threads: { [seen.thread]: words } };
      return { thread: seen.thread };
    }
    if (seen.crew) {
      const lines = (seen.lines ?? []).map((text, n) => ({
        kind: "sent",
        id: `s-${n + 1}`,
        at: fixture.tasks.at,
        from: "captain",
        text,
        queued: false,
      }));
      const crew = { taskId: seen.crew, earlier: 0, revision: "2", lines } as CrewTranscript;
      this.lists = { ...this.lists, crew: { [seen.crew]: crew } };
      return { crew: seen.crew };
    }
    if (seen.turn) {
      this.lists = { ...this.lists, turn: seen.turn };
      return "turn";
    }
    if (seen.board && "without" in seen.board) {
      this.rows.delete(seen.board.without);
      return { task: seen.board.without };
    }
    const entry = seen.board ?? seen.record;
    if (!entry) throw new Error("A reading that shows nothing");
    (seen.board ? this.rows : this.records).set(entry.of, from(fixture.tasks.home, entry));
    return { task: entry.of };
  }
}

const OUTCOMES = { accept: "accepted", refuse: "refused", lose: "lost" } as const;

describe("what becomes of a press, as both phones replay it", () => {
  it("holds a case for every way a press can end", () => {
    expect(fixture.settles.cases.length).toBeGreaterThan(20);
  });

  for (const { name, steps } of fixture.settles.cases)
    it(name, () => {
      const window = new Window();
      const names: string[] = [];
      const told: string[] = [];
      let presses: readonly Press[] = [];
      let readings = 0;
      const take = (event: PressEvent) => {
        const step = stepLedger(presses, event, window.home);
        presses = step.presses;
        // A sighting is the window's own report, so nobody is told of one that did not arrive.
        for (const { press, end } of step.ended)
          if ((end === "refused" || end === "unconfirmed") && press.intent.kind !== "seen")
            told.push(names[press.id - 1] as string);
      };
      for (const [at, step] of steps.entries()) {
        if (step.do === "press") {
          const id = names.push(step.press);
          const press: Press = { id, at: fixture.tasks.at, state: "sent", intent: step.intent };
          take({ kind: "pressed", presses: [press] });
        } else if (step.do === "wait") take({ kind: "waited", id: names.indexOf(step.press) + 1 });
        else if (step.do === "see") {
          const of = window.see(step);
          if (step.read !== "after") take({ kind: "heard" });
          else
            take({
              kind: "heard",
              reading: { of, asked: ++readings },
              overtaken: window.answered(step),
            });
        } else if (step.do === "close") {
          window.closed(step.task);
          take({ kind: "heard" });
        } else if (step.do !== "open")
          take({
            kind: "settled",
            id: names.indexOf(step.press) + 1,
            outcome: OUTCOMES[step.do],
            readings,
          });
        const drawn = presses.filter(({ counted }) => !counted).map(({ id }) => names[id - 1]);
        const where = `step ${at + 1}, ${step.do}`;
        if (step.pending) expect(drawn, `${where}: drawn`).toEqual(step.pending);
        if (step.told) expect(told, `${where}: told`).toEqual(step.told);
      }
    });
});

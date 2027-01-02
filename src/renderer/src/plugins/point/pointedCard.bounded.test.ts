import type { PanelRest } from "@shared/plugins/panelActionIds";
import { REST_MS } from "@shared/plugins/restClock";
import { expect, it } from "vitest";
import type { StackEntry } from "../../app/stack";
import { PREPARED_REST_MS } from "../../app/stage/atRest";
import { entryToPrepare, unpreparable } from "../../app/stage/entryView";
import {
  emptySlots,
  retireSlot,
  revealSlot,
  type StageSlots,
  selectSlots,
  slotRoles,
} from "../../cards/stageSlots";
import { createRowRest } from "../../frameRealm/rowRest";
import { createPointedCard } from "./pointedCard";

/**
 * Preparing the card of the row pointed at, over every order of events up to
 * a bound, on the real page watcher, pointing store and stage slots.
 *
 * Intent: "but what if i move my mouse quickly over a ton of rows? would this
 * then load a ton of cards all at the same time?", and the approved answer:
 * the row you point at, one card at a time.
 *
 * The rules, at every step:
 * - at most one card is prepared, and none in a hidden or resting window;
 * - a put-aside card is prepared only once its row was rested on: the pointer
 *   for 50 ms on it, with 50 ms gone since a scroll last carried its page; the
 *   keyboard's focus not sweeping; or a button down;
 * - a pointer still for 50 ms on a row has that row's card prepared, however
 *   long the window went untouched before;
 * - a press shows the pressed row's card, on the page prepared for it, as the
 *   stack holds the card now;
 * - no put-aside card is shown before its row was pressed;
 * - with the row left, its card is no longer prepared.
 *
 * Row `a` hears the pointer as a Tasks row does, once as it arrives and not
 * as it crosses the row's own parts; `b` as a board tile does, which React
 * tells while the pointer leaves the element before.
 */

/** `none` is the panel's empty ground, which names no task. */
type Row = "a" | "b" | "none";
const EVENTS = [
  "over a",
  "over b",
  "over none",
  "leave",
  "move across its parts",
  "scroll in the page",
  "scroll around it",
  "scroll beside it",
  "the list moves by itself",
  "the keyboard's row moves by itself",
  "40 ms",
  "50 ms",
  "down",
  "click",
  "cancel",
  "ring a",
  "held arrow to b",
  "arrow up",
  "enter",
  "revise a",
  "opened",
  "refused",
  "moves done",
  "close",
  "hide or show",
  "a minute",
] as const;
type Event = (typeof EVENTS)[number];

const AROUND = { contains: (one: unknown) => one === FRAME, parentNode: null } as Node;
const BESIDE = { contains: () => false, parentNode: null } as unknown as Node;
const FRAME = { parentNode: AROUND } as unknown as HTMLIFrameElement;
const ROWS: Row[] = ["a", "b", "none"];
const ROW_HEIGHT = 10;
/** A rest comes a moment after the hand that made it, and the window's minute counts from the rest. */
const UNTOUCHED_MS = PREPARED_REST_MS + 1_000;
/** What only the page or the app does; every other event but time passing is the person's. */
const UNATTENDED: ReadonlySet<Event> = new Set([
  "40 ms",
  "50 ms",
  "a minute",
  "the list moves by itself",
  "the keyboard's row moves by itself",
  "revise a",
  "opened",
  "refused",
  "moves done",
  "close",
  "hide or show",
]);
const entry = (id: string, body = "first") => ({ id, body }) as unknown as StackEntry;

/** A window with the Tasks panel, and `stack` on its stage. */
function world(stack: string[]) {
  let now = 0;
  let timers: { at: number; run: () => void }[] = [];
  const clock = {
    now: () => now,
    after: (ms: number, run: () => void) => {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return () => {
        timers = timers.filter((one) => one !== timer);
      };
    },
  };
  const pass = (ms: number) => {
    const until = now + ms;
    for (;;) {
      const due = timers.filter((one) => one.at <= until).sort((x, y) => x.at - y.at)[0];
      if (!due) break;
      timers = timers.filter((one) => one !== due);
      now = due.at;
      due.run();
    }
    now = until;
  };

  let cards = new Map([...stack, "a", "b"].map((id) => [id, entry(id)]));
  let shown: string | null = stack[0] ?? null;
  let settled = true;
  let hidden = false;
  /** When the window last heard it was touched. */
  let heardAt = 0;
  const resting = () => now - heardAt >= PREPARED_REST_MS;
  let slots: StageSlots<string> = emptySlots();
  let prepared: StackEntry | undefined;

  // What the person did, kept apart from what the code made of it.
  let touchedAt = 0;
  let over: Row | null = null;
  let ring: Row | null = null;
  let sweeping = false;
  let still = 0;
  /** Since a scroll around the page, which only the window hears. */
  let carried = REST_MS;
  let stoodStill = false;
  let downOn: Row | null = null;
  let opening: { row: "a" | "b"; done: () => void; ready: boolean } | null = null;
  const rested = new Set<string>();
  const pressed = new Set<string>();
  const everPrepared = new Set<string>();

  // The page: how far its rows are scrolled, where the pointer is in it, and
  // the row the panel last named, by whichever hand.
  let offset = 0;
  let y = 0;
  let peeked: Row | null = null;
  let peekedByKey = false;
  const boxOf = (row: Row) => {
    const top = ROWS.indexOf(row) * ROW_HEIGHT + offset;
    return { top, bottom: top + ROW_HEIGHT, left: 0, right: 100 };
  };
  const pointedCard = createPointedCard(clock);
  const rest = createRowRest((said: PanelRest) => {
    if (said?.byHand) heardAt = now;
    pointedCard.rest(FRAME, said?.taskId ?? null, said?.by);
  }, clock);

  const render = () => {
    const at = pointedCard.get();
    const next = entryToPrepare(
      at === null ? undefined : cards.get(at),
      shown === null
        ? undefined
        : [...stack].map((id) => cards.get(id)).find((c) => c && c.id !== shown),
      shown ?? undefined,
    );
    prepared =
      next.entry &&
      unpreparable(next.entry, !hidden, resting()) === null &&
      (!next.waits || settled)
        ? next.entry
        : undefined;
    slots = selectSlots(slots, shown, prepared?.id ?? null, "drawing");
  };
  const open = async (row: Row, ready = true) => {
    if (row === "none" || opening) return;
    let done = () => {};
    const shownAt = new Promise<void>((resolve) => {
      done = resolve;
    });
    pressed.add(row);
    opening = { row, done, ready };
    void pointedCard.through(() => shownAt);
  };
  const pressDone = async () => {
    opening?.done();
    opening = null;
    await new Promise<void>((resolve) => queueMicrotask(() => queueMicrotask(resolve)));
  };

  const may: Record<Event, () => boolean> = {
    "over a": () => over !== "a" && downOn === null,
    "over b": () => over !== "b" && downOn === null,
    "over none": () => over !== "none" && downOn === null,
    leave: () => over !== null && downOn === null,
    "move across its parts": () => over !== null && downOn === null,
    "scroll in the page": () => over !== null && downOn === null,
    "scroll around it": () => over !== null && downOn === null,
    "scroll beside it": () => carried < REST_MS,
    "the list moves by itself": () => (over !== null || ring !== null) && downOn === null,
    "the keyboard's row moves by itself": () =>
      ring !== null && peeked === ring && peekedByKey && over !== ring && downOn === null,
    "40 ms": () => true,
    "50 ms": () => true,
    down: () => over !== null && downOn === null && opening === null,
    click: () => downOn !== null,
    cancel: () => downOn !== null,
    "ring a": () => ring !== "a" && downOn === null,
    "held arrow to b": () => ring === "a",
    "arrow up": () => sweeping,
    enter: () => ring !== null && opening === null,
    "revise a": () => cards.get("a") !== undefined,
    opened: () => opening !== null,
    refused: () => opening !== null,
    "moves done": () => !settled,
    close: () => shown !== null && opening === null,
    "hide or show": () => true,
    "a minute": () => !resting(),
  };
  const pointerOn = (row: Row) => peeked === row && !peekedByKey;
  const noteStill = () => {
    if (over && pointerOn(over) && still >= REST_MS) stoodStill = true;
    if (over && pointerOn(over) && stoodStill && carried >= REST_MS) rested.add(over);
  };
  const name = (row: Row | null, byKey = false) => {
    if (row === null && peeked === null) return;
    peeked = row;
    peekedByKey = byKey;
    pointedCard.pointing(FRAME, () => (row === "none" ? null : row));
    if (row === null) rest.name(null);
    else rest.name(row, boxOf(row));
  };
  const leaveRow = (row: Row | null) => {
    if (row !== null && peeked === row) name(null);
  };
  /** The events a browser sends as what is under the pointer changes, the page's first and then React's. */
  const cross = (to: Row | null) => {
    const from = over;
    const place = to && { x: 1, y };
    over = to;
    still = 0;
    stoodStill = false;
    if (from !== null) {
      rest.leaving(place);
      leaveRow(from);
      if (to === "b") name("b");
      if (to === "none") name(null);
    }
    if (place === null) return;
    rest.pointing(place);
    if (to === "a" || (to === "b" && from === null)) name(to);
  };
  const point = (row: Row | null) => {
    if (row) y = boxOf(row).top + 1;
    cross(row);
    if (row) rest.moved({ x: 1, y });
  };
  const rowAfter = () => ROWS[(ROWS.indexOf(over as Row) + 1) % ROWS.length] as Row;
  const focus = (row: Row) => {
    leaveRow(ring);
    ring = row;
    name(row, true);
  };
  const wait = (ms: number) => {
    pass(ms);
    still += ms;
    carried += ms;
    noteStill();
  };
  const step: Record<Event, () => void | Promise<void>> = {
    "over a": () => point("a"),
    "over b": () => point("b"),
    "over none": () => point("none"),
    leave: () => point(null),
    "move across its parts": () => {
      still = 0;
      const { top } = boxOf(over as Row);
      y = y === top + 1 ? top + 8 : top + 1;
      rest.leaving({ x: 1, y });
      rest.pointing({ x: 1, y });
      rest.moved({ x: 1, y });
    },
    "scroll in the page": () => {
      const to = rowAfter();
      offset += y - 1 - boxOf(to).top;
      rest.wheeled();
      rest.scrolled();
      // A panel lets go of a row it named that has moved.
      name(null);
      cross(to);
      rest.moved({ x: 1, y });
    },
    // A row that arrives above: the keyboard's row is named again where it is
    // now, and the browser finds another one under a pointer nobody moved.
    "the list moves by itself": () => {
      const to = over && rowAfter();
      offset += to ? y - 1 - boxOf(to).top : 1;
      if (ring !== null && peeked === ring && peekedByKey) name(ring, true);
      else name(null);
      if (to) cross(to);
    },
    // A row that arrives between the two, with the pointer's own row where it was.
    "the keyboard's row moves by itself": () => name(ring, true),
    // Until the browser finds what is under the pointer now, the page hears nothing.
    "scroll around it": () => {
      carried = 0;
      heardAt = now;
      pointedCard.scrolled(AROUND);
    },
    "scroll beside it": () => {
      heardAt = now;
      pointedCard.scrolled(BESIDE);
    },
    "40 ms": () => wait(40),
    "50 ms": () => wait(50),
    down: () => {
      downOn = over;
      if (over) rested.add(over);
      rest.pressed();
      // The panel lets go of its row as a button goes down, and the row before loses the focus.
      name(null);
      ring = null;
    },
    click: async () => {
      const row = downOn as Row;
      downOn = null;
      rest.released();
      await open(row);
    },
    cancel: () => {
      downOn = null;
      rest.released();
    },
    "ring a": () => {
      rest.keyDown(false);
      focus("a");
      rested.add("a");
    },
    "held arrow to b": () => {
      rest.keyDown(true);
      sweeping = true;
      focus("b");
    },
    "arrow up": () => {
      sweeping = false;
      rest.keyUp();
      if (peeked && peekedByKey) rested.add(peeked);
    },
    enter: async () => {
      const row = ring as Row;
      // With the pointer on another row since, or on this one just now, its card is not prepared.
      const ready = peeked === row && (peekedByKey || (still >= REST_MS && carried >= REST_MS));
      rest.keyDown(false);
      if (peeked && peekedByKey) rested.add(peeked);
      ring = null;
      leaveRow(row);
      await open(row, ready);
    },
    "revise a": () => {
      cards = new Map(cards).set("a", entry("a", "second"));
    },
    opened: async () => {
      if (!opening) return;
      const { row } = opening;
      const before = slots.warm;
      // The press is shown in the same render that brings the card to the front.
      shown = row;
      settled = false;
      render();
      expect(slots.shown?.id).toBe(row);
      // A window with nothing prepared, or a page put down for its own rest, opens the card anew.
      if (before?.id === row) expect(slots.shown?.key).toBe(before.key);
      await pressDone();
    },
    refused: async () => {
      if (opening && opening.row !== shown) pressed.delete(opening.row);
      await pressDone();
    },
    "moves done": () => {
      if (slots.shown) slots = revealSlot(slots, slots.shown.key);
      if (slots.outgoing) slots = retireSlot(slots, slots.outgoing.key);
      settled = true;
    },
    close: () => {
      const gone = shown as string;
      pressed.delete(gone);
      shown = stack.find((id) => id !== gone) ?? null;
      settled = false;
    },
    "hide or show": () => {
      hidden = !hidden;
    },
    "a minute": () => wait(UNTOUCHED_MS),
  };

  const check = () => {
    const roles = slotRoles(slots);
    const unseen = roles.filter(({ role }) => role === "warm" || role === "parked");
    expect(unseen.length, "cards prepared at once").toBeLessThanOrEqual(1);
    const warm = unseen[0]?.id;
    if (hidden || resting()) expect(warm, "prepared in a hidden or resting window").toBeUndefined();
    if (now - touchedAt >= UNTOUCHED_MS)
      expect(warm, "prepared in a window nobody touched for a minute").toBeUndefined();
    if (warm === "a" || warm === "b") {
      expect([...rested], `${warm} prepared with its row never rested on`).toContain(warm);
      expect(prepared, "the prepared card, as the stack holds it").toBe(cards.get(warm));
      everPrepared.add(warm);
    }
    // A row under a button that is down, or whose press is under way, has its card ready to show.
    const awaited = downOn ?? (opening?.ready ? opening.row : undefined);
    if (
      awaited &&
      awaited !== "none" &&
      awaited !== shown &&
      !hidden &&
      !resting() &&
      !slots.outgoing
    )
      expect(warm, "the pressed row's card is the one prepared").toBe(awaited);
    const pointedAt =
      still >= REST_MS && carried >= REST_MS && Math.max(still, now - touchedAt) < PREPARED_REST_MS;
    if (pointedAt && !downOn && !opening && (over === "a" || over === "b") && pointerOn(over)) {
      expect(resting(), "a window pointed at counts as untouched").toBe(false);
      if (over !== shown && !hidden && !slots.outgoing)
        expect(warm, "the row the pointer is still on has its card prepared").toBe(over);
    }
    for (const { id, role } of roles)
      if ((id === "a" || id === "b") && role === "shown" && !stack.includes(id))
        expect([...pressed], `${id} shown with its row never pressed`).toContain(id);
    if (peeked === null && !downOn && !opening && timers.length === 0)
      expect(["a", "b"], "still prepared once its row was left").not.toContain(warm);
  };
  render();
  return {
    may: (event: Event) => may[event](),
    async run(event: Event) {
      if (!UNATTENDED.has(event)) touchedAt = now;
      await step[event]();
      render();
      check();
    },
    everPrepared,
    end: () => {
      opening?.done();
    },
  };
}

/** Every sequence of `length` events that can happen, each on a window of its own. */
async function every(
  stack: string[],
  length: number,
  start: Event[],
): Promise<{ tried: number; prepared: number }> {
  let tried = 0;
  let prepared = 0;
  // The first order that breaks each rule: one run then names every rule broken.
  const broken = new Map<string, string>();
  const from = async (events: Event[]): Promise<void> => {
    const at = world(stack);
    try {
      for (const event of events) await at.run(event);
    } catch (error) {
      const [rule = ""] = String(error).split("\n");
      if (!broken.has(rule)) broken.set(rule, events.join(" > "));
      at.end();
      return;
    }
    const next = events.length < length ? EVENTS.filter(at.may) : [];
    if (next.length === 0) {
      tried += 1;
      if (at.everPrepared.size > 0) prepared += 1;
    }
    at.end();
    for (const event of next) await from([...events, event]);
  };
  await from(start);
  expect(Object.fromEntries(broken), "orders that break a rule").toEqual({});
  return { tried, prepared };
}

const LENGTH = 5;

it.each<[string, string[], number, Event[]]>([
  ["with cards on the stage", ["one", "two"], LENGTH, []],
  ["on an empty stage", [], LENGTH, []],
  ["after the pointer reached a row", ["one", "two"], LENGTH + 1, ["over a", "40 ms"]],
  ["in a window left untouched", ["one", "two"], LENGTH + 1, ["over a", "a minute"]],
])(
  `prepares only the card of the row rested on, in every order of events, %s`,
  async (_name, stack, length, start) => {
    const { tried, prepared } = await every(stack, length, start);
    expect(prepared, "sequences that prepared a put-aside card").toBeGreaterThan(1_000);
    console.log(`[bounded] ${tried} sequences, ${prepared} prepared a put-aside card`);
  },
  160_000,
);

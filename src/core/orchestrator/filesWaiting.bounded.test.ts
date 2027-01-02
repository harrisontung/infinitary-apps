/**
 * Two rules of the line that says a file waits on another screen
 * (docs/card-authoring.md, "Files that wait elsewhere"), tried on the real
 * drafts and saved record in every order of up to four events for two
 * devices, from nothing waiting, one device holding a file and both:
 *
 * 1. A line in the present tense shows only while that device is connected
 *    and its last list holds files for that card.
 * 2. A device's list never changes what another device said.
 *
 * What each device should read as is worked out here from the events alone.
 * The third rule, about clients and first mates without the change, is
 * tried in ../connection/reviewModelDraftCompatibility.test.ts and
 * src/main/shell.firstMates.test.ts.
 */
import type { CardDraft } from "@shared/cardDrafts";
import type { Card } from "@shared/cards";
import { expect, it } from "vitest";
import type { BrowserViewer } from "../browser/browserViews";
import { CardStore } from "../storage/cardStore";
import { openInMemoryDatabase } from "../storage/db";
import { CardDrafts } from "./cardDrafts";

const DEVICES = ["pro", "air"] as const;
type Device = (typeof DEVICES)[number];
const DEVICE_EVENTS = ["attach", "remove", "drop", "return", "app-restart"] as const;
type Event =
  | { device: Device; does: (typeof DEVICE_EVENTS)[number] }
  | { device?: undefined; does: "home-restart" | "card-closes" | "card-opens-anew" };

const EVENTS: Event[] = [
  ...DEVICES.flatMap((device) => DEVICE_EVENTS.map((does) => ({ device, does }))),
  { does: "home-restart" },
  { does: "card-closes" },
  { does: "card-opens-anew" },
];
const STARTS: Event[][] = [
  [],
  [{ device: "pro", does: "attach" }],
  [
    { device: "pro", does: "attach" },
    { device: "air", does: "attach" },
  ],
];

const CARD: Card = {
  id: "card-1",
  author: "firstmate",
  priority: 20,
  title: "Choose where the survey starts",
  meta: "firstmate",
  body: "<p>Pick a harbour.</p>",
  actions: [{ id: "go", label: "Start the survey" }],
  status: "ready",
  createdAt: 1,
};

/** What the captain sees of one device: how many wait there, and since when it is out of reach. */
type Line = { files: number; saidAt: number; past?: number };

const db = openInMemoryDatabase();
const cards = new CardStore(db);

/** The first broken promise in one order of events, or undefined. */
function play(order: readonly Event[]): string | undefined {
  let clock = 1_000;
  let opening = 0;
  const open = () => cards.upsert({ ...CARD, lifecycleId: `opening-${++opening}` });
  db.prepare("DELETE FROM cards").run();
  open();
  let up = true;
  /** What every window was last told of the card. */
  let shown: CardDraft["waiting"];
  const start = () => {
    const drafts = new CardDrafts(db, (draft) => (shown = draft.waiting), {
      own: () => "Studio",
      known: (id) => ({ name: id }),
      now: () => clock,
    });
    drafts.waiting.started();
    shown = drafts.read()[0]?.waiting;
    return drafts;
  };
  let drafts = start();

  /** Each device's window: what its field holds, and its connection's end while it has one. */
  const windows = new Map<Device, { files: number; end?: () => void }>();
  const expected = new Map<Device, Line>();
  const say = (device: Device) => {
    const window = windows.get(device);
    if (!window) return;
    if (!window.end) {
      const viewer = connection(device);
      window.end = viewer.end;
      viewers.set(device, viewer.viewer);
    }
    const page = {
      page: `${device}-page`,
      cards: window.files > 0 ? [{ card: CARD.id, pictures: 0, files: window.files }] : [],
    };
    drafts.waiting.hear(viewers.get(device) as BrowserViewer, [page]);
    if (up && window.files > 0) expected.set(device, { files: window.files, saidAt: clock });
    else expected.delete(device);
  };
  const viewers = new Map<Device, BrowserViewer>();
  for (const device of DEVICES) {
    windows.set(device, { files: 0 });
    say(device);
  }
  const drop = (device: Device) => {
    const window = windows.get(device);
    window?.end?.();
    if (window) window.end = undefined;
    const line = expected.get(device);
    if (line) expected.set(device, { ...line, past: clock });
  };

  for (const [at, event] of order.entries()) {
    clock += 1_000;
    const window = event.device && windows.get(event.device);
    const connected = window?.end !== undefined;
    const others = () =>
      JSON.stringify(
        (drafts.of(CARD.id).waiting ?? []).filter((one) => one.device !== event.device),
      );
    const before = others();
    if (event.device && window) {
      // A field takes a file with the connection down too, and its device says so once it is back.
      if (event.does === "attach" && up) window.files += 1;
      if (event.does === "remove") window.files = 0;
      if (event.does === "drop" && connected) drop(event.device);
      if (event.does === "app-restart") {
        if (connected) drop(event.device);
        window.files = 0;
      }
      const says = event.does === "return" || event.does === "app-restart" || connected;
      if (says && event.does !== "drop") say(event.device);
      if (others() !== before) return `event ${at}: ${event.device} changed another device's line`;
    } else if (event.does === "home-restart") {
      // Its connections end unheard: the program is gone. Each device says its list as it is back.
      for (const [device, held] of windows) {
        held.end = undefined;
        const line = expected.get(device);
        if (line) expected.set(device, { ...line, past: line.past ?? line.saidAt });
      }
      drafts = start();
    } else {
      // The card's fields go with it on every device, which then says a list without it.
      db.prepare("DELETE FROM cards").run();
      up = false;
      expected.clear();
      if (event.does === "card-opens-anew") {
        open();
        up = true;
      }
      for (const [device, held] of windows) {
        held.files = 0;
        if (held.end) say(device);
      }
      shown = drafts.of(CARD.id).waiting;
    }

    const read = drafts.of(CARD.id).waiting ?? [];
    for (const device of DEVICES) {
      const one = read.find((waiting) => waiting.device === device);
      const line = expected.get(device);
      if (one?.files !== line?.files)
        return `event ${at}: ${device} reads ${one?.files}, holds ${line?.files}`;
      if (!one || !line) continue;
      if ((one.heardAt === undefined) !== (line.past === undefined))
        return `event ${at}: ${device} reads as ${one.heardAt === undefined ? "in" : "out of"} reach`;
      if (one.heardAt !== line.past)
        return `event ${at}: ${device} was last in reach at ${line.past}, reads ${one.heardAt}`;
    }
    if (up && JSON.stringify(shown ?? []) !== JSON.stringify(read))
      return `event ${at}: the windows were last told ${JSON.stringify(shown)}, the draft reads ${JSON.stringify(read)}`;
  }
  return undefined;
}

function connection(device: Device): { viewer: BrowserViewer; end: () => void } {
  const listeners: (() => void)[] = [];
  return {
    viewer: { device, show: () => {}, onGone: (listener) => void listeners.push(listener) },
    end: () => {
      for (const listener of listeners) listener();
    },
  };
}

/** Whether an event can happen after these: a device out of reach cannot drop, nor an empty field lose a file. */
function canHappen(before: readonly Event[], { device, does }: Event): boolean {
  let up = true;
  let connected = true;
  let holds = false;
  for (const event of before) {
    if (event.does === "card-closes" || event.does === "card-opens-anew") {
      up = event.does === "card-opens-anew";
      holds = false;
    } else if (event.does === "home-restart") connected = false;
    else if (event.device === device) {
      if (event.does === "attach") holds = true;
      if (event.does === "remove" || event.does === "app-restart") holds = false;
      if (event.does === "drop") connected = false;
      if (event.does === "return" || event.does === "app-restart") connected = true;
    }
  }
  if (does === "attach" || does === "card-closes") return up;
  if (does === "remove") return holds;
  if (does === "drop") return connected;
  return does !== "return" || !connected;
}

function* orders(start: readonly Event[], depth: number): Generator<Event[]> {
  if (depth === 0) {
    yield [...start];
    return;
  }
  for (const rest of orders(start, depth - 1))
    for (const event of EVENTS) if (canHappen(rest, event)) yield [...rest, event];
}

it.each([0, 1, 2])(
  "says a file waits only while its device is connected and holds it, whatever the other device says, in any order of four events from start %i",
  async (index) => {
    const start = STARTS[index] ?? [];
    let cases = 0;
    for (const order of orders(start, 4)) {
      cases += 1;
      const broken = play(order);
      if (broken) expect.fail(`${broken} in ${JSON.stringify(order)}`);
      // Statements a long loop leaves are freed only between its turns.
      if (cases % 500 === 0) await new Promise((next) => setImmediate(next));
    }
    expect(cases).toBeGreaterThan(1_000);
  },
  60_000,
);

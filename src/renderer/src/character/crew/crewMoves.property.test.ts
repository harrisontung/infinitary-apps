import { CLOUD_NAMES, type CloudProvider } from "@shared/cloudSandboxes";
import type { DeviceView } from "@shared/devices";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pickFrom, seededRandom } from "../../../../../tests/helpers/seededRandom";
import { ComputerOrbits, HOME_COMPUTER } from "./computers";
import { type Layer, paintFrame } from "./crewCanvas";
import { cloudGroupOf } from "./crewGroups";
import { CREW_MOVE, type CrewMoveSaid } from "./crewMoves";
import { unitToward } from "./crewMoveWires";
import type { CrewColors } from "./crewmate";
import type { OrbitFrame } from "./orbit";

// The approved plan for a task that moves between computers names two rules
// for every order of events (docs/crew-orbits.md, "A task that moves between
// computers"). The real stage runs over made-up histories of asks, crossings,
// landings, failures, cancels, lost connections and changes of grouping.

const device = (id: string, inReach = true): DeviceView => ({
  id,
  kind: "work",
  name: `Computer ${id}`,
  pairedAt: 1,
  inReach,
});

/** Where a crewmate's record says it works, as the board names it, its move, and when its last move ended. */
type Record = { at: string; move: CrewMoveSaid | null; since: number; ended: number };
const HOME = "this-mac";
const CLOUDS = ["cloud:e2b", "cloud:agent37"];
/** A provider only a newer app knows sits at home and draws no move. */
const groupOf = (end: string): string =>
  end === HOME
    ? HOME_COMPUTER
    : end.startsWith("cloud:")
      ? (cloudGroupOf(end.slice(6)) ?? HOME_COMPUTER)
      : end;

const SEED = 25124;
const CASES = 240;
const STEPS = 60;
/** Longer than any way home a move takes. */
const SETTLED_MS = 6_000;
/** A crossing that ends plays its start out and then its way home, in frames up to this long. */
const WAY_HOME_MS = CREW_MOVE.goMs + CREW_MOVE.landMs + 2 * 1_600;
/** A started crewmate's first spark takes this long at most to reach a far group. */
const START_MS = 4_000;

class History {
  now = 1_000;
  readonly model: ComputerOrbits;
  readonly crew = new Map<string, Record>();
  readonly away = new Set<string>();
  /** When each group last lost a seat. */
  readonly left = new Map<string, number>();
  grouping: "computer" | "project" | "none" = "computer";
  readonly computers: string[];
  private born = 0;

  constructor(
    private readonly random: () => number,
    private readonly still: boolean,
  ) {
    this.model = new ComputerOrbits(this.now, random);
    const count = pickFrom(random, [1, 2, 4, 8]);
    this.computers = Array.from({ length: count }, (_, i) => `d${i}`);
    this.configure();
    for (let i = 0; i < pickFrom(random, [1, 3, 9]); i++) this.start();
  }

  configure(): void {
    this.model.configure(
      this.computers.map((id) => device(id, !this.away.has(id))),
      "Home",
    );
  }

  place(id: string): void {
    const { at, move } = this.crew.get(id) as Record;
    const cloud = at.startsWith("cloud:");
    this.model.setPlacement(id, at === HOME || cloud ? null : at, cloud ? at.slice(6) : null);
    this.model.setMove(id, move);
  }

  /** Ends its move, if it has one, and leaves the groups it may sit in. */
  end(held: Record): void {
    for (const end of [held.at, ...(held.move ? [held.move.to] : [])])
      this.left.set(groupOf(end), this.now);
    if (held.move) held.ended = this.now;
    held.move = null;
  }

  start(): void {
    const id = `t${this.born++}`;
    this.crew.set(id, {
      at: this.somewhere(),
      move: null,
      since: this.now,
      ended: Number.NEGATIVE_INFINITY,
    });
    this.place(id);
    this.model.spawn(id, this.random() < 0.6 ? "working" : "idle", this.now, this.random() < 0.5);
  }

  somewhere(): string {
    return pickFrom(this.random, [HOME, ...CLOUDS, "cloud:unheard-of", ...this.computers]);
  }

  /** One thing that can happen to one crewmate, or to the stage. */
  happen(): string {
    const ids = [...this.crew.keys()];
    const roll = this.random();
    if (roll < 0.06 || ids.length === 0) {
      this.start();
      return "start";
    }
    const id = pickFrom(this.random, ids);
    const held = this.crew.get(id) as Record;
    if (roll < 0.11) {
      this.end(held);
      this.crew.delete(id);
      this.model.leave(id, this.random() < 0.5 ? "home" : "away", this.now);
      return `${id} leaves`;
    }
    if (roll < 0.16) {
      const away = pickFrom(this.random, this.computers);
      if (!this.away.delete(away)) this.away.add(away);
      this.configure();
      return `${away} reach`;
    }
    if (roll < 0.21) {
      this.grouping = pickFrom(this.random, ["computer", "computer", "project", "none"] as const);
      this.model.setGrouping(
        this.grouping === "computer"
          ? null
          : ({
              grouping: this.grouping,
              projects: [
                { id: "p0", name: "P0" },
                { id: "p1", name: "P1" },
              ],
              projectOf: (task: string) => `p${Number(task.slice(1)) % 2}`,
              focus: null,
            } as never),
      );
      return `group by ${this.grouping}`;
    }
    if (roll < 0.25) {
      this.model.setPage(Math.floor(this.random() * 3));
      return "page";
    }
    if (roll < 0.3) {
      this.model.setStatus(id, this.random() < 0.5 ? "working" : "idle");
      return `${id} status`;
    }
    if (!held.move || roll < 0.36) {
      const to = this.somewhere();
      this.end(held);
      held.move =
        to === held.at
          ? null
          : { from: held.at, to, state: this.random() < 0.7 ? "waiting" : "moving" };
    } else if (held.move.state === "waiting" && roll < 0.7)
      held.move = { ...held.move, state: "moving" };
    else {
      // It lands, or stays where it was: failed, called off or its computer lost.
      const { to } = held.move;
      this.end(held);
      if (this.random() < 0.6) held.at = to;
    }
    this.place(id);
    return `${id} ${JSON.stringify(held)}`;
  }

  frame(ms: number): OrbitFrame {
    this.now += ms;
    return this.model.update(this.now, this.still);
  }
}

/** What in a frame breaks the first rule: one of each crewmate, whole only where its record names. */
function wrongIn(history: History, frame: OrbitFrame): string[] {
  const wrong: string[] = [];
  const halves = new Map((frame.moves ?? []).map((move) => [move.id, move]));
  if (halves.size !== (frame.moves ?? []).length) wrong.push("one crewmate crosses twice");
  const seen = new Map<string, number>();
  for (const c of frame.crew) {
    if (c.phase === "leaving") continue;
    seen.set(c.id, (seen.get(c.id) ?? 0) + 1);
    const record = history.crew.get(c.id);
    if (!record) wrong.push(`${c.id} is no crewmate`);
    if (Boolean(c.crossing) !== halves.has(c.id)) wrong.push(`${c.id} is both whole and halved`);
    const group = groupOf(record?.at ?? "");
    if (!c.crossing && history.grouping === "computer" && c.computerId && c.computerId !== group)
      wrong.push(`${c.id} is whole in ${c.computerId}, not ${group}`);
  }
  for (const [id, times] of seen) if (times > 1) wrong.push(`${id} is drawn ${times} times`);
  for (const id of halves.keys()) if (!seen.has(id)) wrong.push(`${id} crosses, unseated`);
  // With every group on one page nobody is missing, once its start has flown in.
  if (history.computers.length < 4)
    for (const [id, { since }] of history.crew)
      if (!seen.has(id) && history.now - since > START_MS) wrong.push(`${id} is not drawn`);
  return wrong;
}

/** What a frame still shows of moves, once every one has ended. */
function leftIn(history: History, frame: OrbitFrame): string[] {
  const left = [
    ...(frame.moves ?? []).map((move) => `${move.id}'s wires`),
    ...frame.crew.flatMap((c) => (c.hop ? [`${c.id}'s hops`] : [])),
    ...frame.crew.flatMap((c) => (c.crossing ? [`${c.id} halved`] : [])),
    ...frame.crew.flatMap((c) => (history.crew.has(c.id) ? [] : [`a seat for ${c.id}`])),
  ];
  const present = history.model.present();
  for (const id of present) if (!history.crew.has(id)) left.push(`${id} is present`);
  return left;
}

/** The group names on screen, read again only when the stage says it changed, as the window does. */
function readNames(model: ComputerOrbits, was: { version: number; names: readonly string[] }) {
  if (was.version === model.version) return was;
  return {
    names: model.labeled().map(({ id, name }) => `${id} "${name}"`),
    version: model.version,
  };
}

/**
 * What the names on screen say that the history's own records do not, by
 * computer: every group on the page that seats somebody is named, its
 * crewmate's or a crossing one's second, and no other once what left it has
 * had its time to go. Home alone is not named.
 */
function namesWrong(history: History, names: readonly string[]): string[] {
  if (history.grouping !== "computer") return [];
  const { now } = history;
  const taken = new Set<string>();
  const may = new Set<string>();
  for (const { at, move, ended } of history.crew.values()) {
    taken.add(groupOf(at));
    if (move?.state !== "moving" || [move.from, move.to].includes("cloud:unheard-of")) continue;
    may.add(groupOf(move.to));
    // One that follows another move opens its seat once that one is over.
    if (now - ended > WAY_HOME_MS) taken.add(groupOf(move.to));
  }
  for (const group of taken) may.add(group);
  for (const [group, left] of history.left) if (now - left <= WAY_HOME_MS) may.add(group);
  // Which page a provider lies on hangs on the providers before it: a name is owed when it is here either way.
  const here = (group: string, held: Set<string>) => {
    const clouds = CLOUDS.map(groupOf).filter((cloud) => cloud === group || held.has(cloud));
    const at = history.model.page * 5;
    return [...history.computers, ...clouds].slice(at, at + 5).includes(group);
  };
  const owed = [...taken].filter((group) => here(group, taken) && here(group, may));
  const allowed = [...may].filter((group) => here(group, taken) || here(group, may));
  if (owed.length > 0 && taken.has(HOME_COMPUTER)) owed.push(HOME_COMPUTER);
  if (allowed.length > 0 && may.has(HOME_COMPUTER)) allowed.push(HOME_COMPUTER);
  const said =
    names.length === 1 && names[0] === nameOf(HOME_COMPUTER) ? ["home alone is named"] : [];
  return [
    ...said,
    ...owed.map(nameOf).flatMap((name) => (names.includes(name) ? [] : [`no name ${name}`])),
    ...names.flatMap((name) => (allowed.map(nameOf).includes(name) ? [] : [`a name ${name}`])),
  ];
}

const nameOf = (group: string): string => {
  const cloud = CLOUDS.find((each) => groupOf(each) === group);
  const name = cloud
    ? CLOUD_NAMES[cloud.slice(6) as CloudProvider]
    : group === HOME_COMPUTER
      ? "Home"
      : `Computer ${group}`;
  return `${group} "${name}"`;
};

describe("a task's move between computers, over made-up histories", () => {
  it("draws each crewmate once, whole only where its record names, and leaves nothing of a move that ended", () => {
    const random = seededRandom(SEED);
    const wrong: string[] = [];
    const seen = { waiting: 0, crossing: 0, together: 0 };
    for (let k = 0; k < CASES && wrong.length === 0; k++) {
      const history = new History(random, random() < 0.2);
      const told: string[] = [];
      let named: ReturnType<typeof readNames> = { version: -1, names: [] };
      const check = (found: string[]) => {
        if (found.length > 0) wrong.push(`case ${k}: ${found.join("; ")} after ${told.slice(-6)}`);
      };
      for (let s = 0; s < STEPS && wrong.length === 0; s++) {
        told.push(history.happen());
        named = readNames(history.model, named);
        check(namesWrong(history, named.names));
        for (const ms of [16, pickFrom(random, [16, 90, 400, 1_600])]) {
          const frame = history.frame(ms);
          check(wrongIn(history, frame));
          named = readNames(history.model, named);
          check(namesWrong(history, named.names));
          if (frame.crew.some((c) => c.hop)) seen.waiting++;
          if (frame.moves) seen.crossing++;
          if ((frame.moves?.length ?? 0) > 1) seen.together++;
        }
      }
      // Every move ends one way or the other.
      for (const [id, record] of history.crew) {
        if (!record.move) continue;
        const { to } = record.move;
        history.end(record);
        if (random() < 0.5) record.at = to;
        history.place(id);
      }
      for (let ms = 0; ms < SETTLED_MS; ms += 200) check(wrongIn(history, history.frame(200)));
      const last = history.frame(16);
      named = readNames(history.model, named);
      check([
        ...wrongIn(history, last),
        ...leftIn(history, last),
        ...namesWrong(history, named.names),
      ]);
    }
    expect(wrong).toEqual([]);
    // The histories reached what the rules are about.
    expect(Math.min(seen.waiting, seen.crossing, seen.together)).toBeGreaterThan(200);
  });
});

// INF-25090: a waiting task's wires hop toward the computer it will move to, which may have no group on the stage yet.
it.each([
  ["right", "d0", null],
  ["left", "d1", "d0"],
])("hops toward where a computer with no crew yet opens, on the %s", (side, to, crewed) => {
  const model = new ComputerOrbits(0);
  model.configure([device("d0", true), device("d1", true)], "Home");
  model.setPlacement("other", crewed);
  model.spawn("other", "idle", 0, true);
  model.setPlacement("mover", null);
  model.spawn("mover", "working", 0, true);
  model.setMove("mover", { from: HOME, to, state: "waiting" });
  const mover = model.update(3_000, true).crew.find((c) => c.id === "mover");
  model.setMove("mover", { from: HOME, to, state: "moving" });
  model.update(3_000, true);
  const opened = model.clusters().find((c) => c.id === to);
  if (!mover?.hop || !opened) throw new Error("The move is not drawn");
  const way = unitToward(mover, opened);
  expect(Math.sign(opened.x)).toBe(side === "right" ? 1 : -1);
  expect(mover.hop.ux).toBeCloseTo(way.x, 6);
  expect(mover.hop.uy).toBeCloseTo(way.y, 6);
});

// The approved plan (INF-25090): "If the other machine is on another page of groups, the crewmate leaves past this page's edge".
it("crosses past the edge of the page its other computer is not on, seen from either page", () => {
  const model = new ComputerOrbits(0);
  // Five groups lie beside home's on a page, so the last two are on the second.
  const devices = Array.from({ length: 7 }, (_, i) => device(`d${i}`));
  model.configure(devices, "Home");
  for (const { id } of devices) {
    model.setPlacement(`at-${id}`, id);
    model.spawn(`at-${id}`, "idle", 0, true);
  }
  const edges = () => {
    const sides = model.clusters().map((c) => [c.x - c.radius, c.x + c.radius]);
    return { left: Math.min(...sides.flat()), right: Math.max(...sides.flat()) };
  };
  model.setMove("at-d0", { from: "d0", to: "d6", state: "waiting" });
  expect(model.update(3_000, true).crew.find((c) => c.id === "at-d0")?.hop?.ux).toBeGreaterThan(0);

  model.setMove("at-d0", { from: "d0", to: "d6", state: "moving" });
  const leaving = model.update(6_000, true).moves?.[0];
  expect(leaving?.src.computerId).toBe("d0");
  expect(leaving?.src.alpha).toBeGreaterThan(0.5);
  expect(leaving?.dst.alpha).toBe(0);
  expect(leaving?.dst.x).toBeGreaterThan(edges().right);

  model.setPage(1);
  const arriving = model.update(6_016, true).moves?.[0];
  expect(arriving?.dst.computerId).toBe("d6");
  expect(arriving?.dst.alpha).toBeGreaterThan(0.5);
  expect(arriving?.src.alpha).toBe(0);
  expect(arriving?.src.x).toBeLessThan(edges().left);
});

// The same plan: "If the old computer is out of reach, the crossing starts from its dimmed seat".
it("starts a crossing from the dimmed seat of a computer out of reach", () => {
  const model = new ComputerOrbits(0);
  model.configure([device("d0")], "Home");
  model.setPlacement("mover", "d0");
  model.spawn("mover", "working", 0, true);
  model.update(3_000, true);
  model.configure([device("d0", false)], "Home");
  const seat = model.update(3_016, true).crew.find((c) => c.id === "mover");
  model.setMove("mover", { from: "d0", to: HOME, state: "moving" });
  const move = model.update(3_032, true).moves?.[0];
  if (!seat || !move) throw new Error("The move is not drawn");
  expect(seat.alpha).toBeLessThan(0.5);
  expect(move.src).toMatchObject({ computerId: "d0", x: seat.x, y: seat.y, alpha: seat.alpha });
  expect(move.dst.alpha).toBeGreaterThan(0.5);
});

// By project the stage groups anew as a crewmate arrives; with no grouping nothing but the change itself ends its move.
it("draws no move with no grouping for a crewmate that arrives after its move was told", () => {
  const model = new ComputerOrbits(0);
  // A computer out of reach keeps its group, so the stage still draws more than one.
  model.configure([device("d0"), device("away", false)], "Home");
  model.setPlacement("stays", "away");
  model.spawn("stays", "idle", 0, true);
  model.setPlacement("mover", null);
  model.setMove("mover", { from: HOME, to: "d0", state: "moving" });
  model.setGrouping({
    grouping: "none",
    projects: [],
    projectOf: () => undefined,
    focus: null,
  } as never);
  model.spawn("mover", "working", 0, true);
  const frame = model.update(3_000, true);
  expect(model.multiple).toBe(true);
  expect(frame.moves).toBeUndefined();
  expect(frame.crew.map((c) => c.id).sort()).toEqual(["mover", "stays"]);
});

// The crew web links crewmates, and a crossing one is one of them, in the seat its record names.
it("links no crewmate of a large crew to a crossing one's second seat", () => {
  const model = new ComputerOrbits(0, seededRandom(SEED));
  model.configure([device("d0")], "Home");
  const ids = Array.from({ length: 120 }, (_, i) => `t${i}`);
  model.setProjectOf(new Map(ids.map((id) => [id, "p0"])));
  for (const id of ids) {
    model.setPlacement(id, "d0");
    model.spawn(id, "idle", 0, true);
  }
  model.setPlacement("mover", null);
  model.spawn("mover", "working", 0, true);
  const plain = model.update(3_000, true).web?.links.length;
  model.setMove("mover", { from: HOME, to: "d0", state: "moving" });
  const ends = (model.update(3_016, true).web?.links ?? []).flatMap((l) => [l.fromId, l.toId]);
  expect(plain).toBeGreaterThan(0);
  expect(new Set(ends)).toEqual(new Set(ids.filter((id) => ends.includes(id))));
});

const COLORS: CrewColors = {
  accent: [127, 220, 255],
  hot: [255, 162, 87],
  quiet: [148, 156, 168],
  bg: [5, 7, 13],
  boost: 1.15,
};

/** A layer that counts the steps drawn on it. */
function countingLayer(count: { steps: number }): Layer {
  const gradient = { addColorStop: () => {} };
  const ctx = new Proxy({} as { [key: string]: unknown }, {
    get: (held, key: string) =>
      held[key] ??
      ((..._: unknown[]) => {
        if (key === "stroke" || key === "fill" || key === "drawImage" || key === "fillRect")
          count.steps++;
        return gradient;
      }),
  });
  return { canvas: {} as HTMLCanvasElement, ctx: ctx as unknown as CanvasRenderingContext2D };
}

describe("what a move adds to drawing", () => {
  beforeEach(() => {
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => null }) });
  });
  afterEach(() => vi.unstubAllGlobals());

  /** Steps over one whole round of the crossing, 16 crew on two computers, `moving` of them in `state`. */
  function steps(moving: number, state: "waiting" | "moving"): number {
    const model = new ComputerOrbits(0, seededRandom(SEED));
    model.configure([device("peer")], "Home");
    for (let i = 0; i < 16; i++) {
      model.setPlacement(`t${i}`, i % 2 ? "peer" : null);
      if (i % 2 === 0 && i / 2 < moving)
        model.setMove(`t${i}`, { from: HOME, to: "peer", state }, true);
      model.spawn(`t${i}`, "working", 0, true);
    }
    model.settleBootRoster(0);
    const count = { steps: 0 };
    for (let now = 50; now <= 8_600; now += 50)
      paintFrame(
        countingLayer(count),
        countingLayer(count),
        { width: 1200, height: 800 },
        model.update(now),
        COLORS,
        now,
        null,
        null,
        null,
        null,
      );
    return count.steps / (8_600 / 50);
  }

  it("adds nothing while tasks wait, and at most three steps a frame for each that crosses", () => {
    const plain = steps(0, "waiting");
    expect(steps(1, "waiting")).toBe(plain);
    expect(steps(8, "waiting")).toBe(plain);
    expect(steps(1, "moving") - plain).toBeLessThanOrEqual(3);
    expect(steps(8, "moving") - plain).toBeLessThanOrEqual(8 * 3);
  });
});

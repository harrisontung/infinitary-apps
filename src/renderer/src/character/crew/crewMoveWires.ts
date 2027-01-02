import { CREW_MOVE, type CrewMove, type CrewMoveWay, easeMove } from "./crewMoves";
import { alongArc, arcBetween } from "./orbitPaths";

/**
 * Where a moving crewmate's wires and corners are (docs/crew-orbits.md, "A
 * task that moves between computers"): a waiting one's short hops toward its
 * destination, and a crossing one's two halves with the wires that fly
 * between them. Plain numbers, with colors left as shares of the crew's own,
 * so the desktop's canvas (./crewMovePaint.ts) and the phones' draw one shape.
 */

type Pt = { x: number; y: number };
export type Corner = Pt & {
  /** How near the corner is, 1 at the glyph's middle. */
  k: number;
};
type Vec3 = readonly [number, number, number];
type Edge = readonly [number, number];
export type WireSolid = {
  v: ReadonlyArray<Vec3>;
  e: ReadonlyArray<Edge>;
  ink: readonly [alpha: number, line: number, node: number];
  nodes?: number;
};

const TAU = Math.PI * 2;
const clamp = (v: number, low = 0, high = 1) => Math.max(low, Math.min(high, v));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const middle = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** A crewmate's corners on screen, as `drawCrewmate` turns its solid. */
export function cornersOf(
  solid: WireSolid,
  at: { x: number; y: number; size: number; spin: number },
): Corner[] {
  const ca = Math.cos(at.spin);
  const sa = Math.sin(at.spin);
  const cb = Math.cos(at.spin * 0.6);
  const sb = Math.sin(at.spin * 0.6);
  const r = at.size * 0.4;
  return solid.v.map(([x, y, z]) => {
    const x1 = x * ca - z * sa;
    const z1 = x * sa + z * ca;
    const k = 3 / (3 - (y * sb + z1 * cb));
    return { x: at.x + x1 * k * r, y: at.y + (y * cb - z1 * sb) * k * r, k };
  });
}

/** A number of its own for each task, 0..1, the same on every app. */
export function moveSeed(id: string): number {
  let hash = 7;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) % 65521;
  return hash / 65521;
}

/** A waiting crewmate's hop, as its frame carries it. */
export type Hop = {
  /** 0..1: how far the hops have come in, or are still to go once called off. */
  k: number;
  /** Rounds since the wait began; null on a still frame, which holds three wires out. */
  beat: number | null;
  /** The way to its destination, of length one. */
  ux: number;
  uy: number;
  seed: number;
};

export function hopOf(move: CrewMove, toward: Pt, now: number, still: boolean): Hop | undefined {
  if (move.askedAt === null) return undefined;
  const into = still ? 1 : easeMove((now - move.askedAt) / CREW_MOVE.hopEaseMs);
  const settled =
    move.phase === "waiting"
      ? 0
      : move.phase === "folding"
        ? easeMove((now - move.endAt) / CREW_MOVE.hopEaseMs)
        : easeMove((now - move.crossAt) / CREW_MOVE.settleMs);
  const k = move.phase !== "waiting" && still ? 0 : into * (1 - settled);
  if (k <= 0) return undefined;
  return {
    k,
    beat: still ? null : (now - move.askedAt) / CREW_MOVE.hopMs,
    ux: toward.x,
    uy: toward.y,
    seed: moveSeed(move.id),
  };
}

/** How far out edge `n` of `edges` is on its hop, 0..1. */
export function hopAt(hop: Hop, n: number, edges: number): number {
  for (let j = 0; j < 3; j++) {
    const t = hop.beat === null ? 0.42 + j * 0.09 : hop.beat - j * CREW_MOVE.hopApart;
    if (t < 0) continue;
    const turn = hop.beat === null ? 0 : Math.floor(t);
    if ((turn * 7 + j * 5 + Math.floor(hop.seed * 31)) % edges !== n) continue;
    const x = clamp((t - turn) / CREW_MOVE.hopOut);
    return Math.sin(x * Math.PI) ** 0.8 * (1 - j * 0.16) * hop.k;
  }
  return 0;
}

/** A wire lifted `out` of its way off the body toward the destination, turning half round as it goes. */
export function hoppedWire(a: Pt, b: Pt, hop: Hop, out: number, size: number): { a: Pt; b: Pt } {
  const c = middle(a, b);
  const x = c.x + hop.ux * size * CREW_MOVE.hopReach * out;
  const y = c.y + hop.uy * size * CREW_MOVE.hopReach * out;
  const cos = Math.cos(out * Math.PI);
  const sin = Math.sin(out * Math.PI);
  const dx = (b.x - a.x) / 2;
  const dy = (b.y - a.y) / 2;
  const rx = dx * cos - dy * sin;
  const ry = dx * sin + dy * cos;
  return { a: { x: x - rx, y: y - ry }, b: { x: x + rx, y: y + ry } };
}

/** How much of a hopping wire's own heat has gone, 0..1. */
export const hopCool = (out: number): number => clamp(out * 2.2);

/** One side of a crossing: the crewmate's seat there, as the frame draws it. */
export type MoveSide = {
  x: number;
  y: number;
  size: number;
  /** 0..1, its group's dimming and the project focus with it; 0 beyond the page's edge. */
  alpha: number;
  depth: number;
  /** The seated crewmate's own heat and wire strength, which it leaves with or lands into. */
  work: number;
  strength: number;
};

/** A group's seat on the stage: its center, and whether it is the first mate's own. */
export type MoveGroup = Pt & { home: boolean };

export type MoveDrawing = {
  move: CrewMove;
  way: CrewMoveWay;
  spin: number;
  src: MoveSide;
  dst: MoveSide;
  /** The two groups' centers. */
  from: MoveGroup;
  to: MoveGroup;
  hop?: Hop;
  now: number;
  still: boolean;
};

/** Which canvas a wire or corner lies on: the crew's near leg, or behind the first mate. */
export type MoveStroke = {
  a: Pt;
  b: Pt;
  /** Shares of the way from the resting color to the working one, and to the lifted accent. */
  heat: number;
  glow: number;
  alpha: number;
  width: number;
  near: boolean;
};
export type MoveDot = { at: Pt; r: number; heat: number; alpha: number; near: boolean };

/** Where a wire is on its round, 0 here and 1 there. */
export function wireAt(t: number, turn: number): number {
  const local = t / CREW_MOVE.wireMs - turn * CREW_MOVE.wireApart;
  if (local <= 0) return 0;
  const p = local % 1;
  if (p < 0.13) return easeMove(p / 0.13);
  if (p < 0.5) return 1;
  if (p < 0.63) return 1 - easeMove((p - 0.5) / 0.13);
  return 0;
}

/** The wires' turns to leave: those nearest the destination first. */
export function wireOrder(solid: WireSolid, at: readonly Corner[], toward: Pt): number[] {
  const order = new Array<number>(solid.e.length).fill(0);
  solid.e
    .map(([i, j], n) => {
      const a = at[i] as Corner;
      const b = at[j] as Corner;
      // Rounded, so two apps whose last digits differ still agree on a tie.
      return { n, d: Math.round(((a.x + b.x) * toward.x + (a.y + b.y) * toward.y) * 1000) };
    })
    .sort((p, q) => q.d - p.d || p.n - q.n)
    .forEach(({ n }, i) => {
      order[n] = (i + 0.5) / solid.e.length;
    });
  return order;
}

export function unitToward(a: Pt, b: Pt): Pt {
  const d = Math.hypot(b.x - a.x, b.y - a.y);
  return d > 0 ? { x: (b.x - a.x) / d, y: (b.y - a.y) / d } : { x: 1, y: 0 };
}

/** Where the wires of several moves run together: a bend under the straight way between two groups. */
export function bendOf(from: MoveGroup, to: MoveGroup): { p: Pt; n: Pt } {
  const u = unitToward(from, to);
  let n = { x: -u.y, y: u.x };
  if (n.y < 0 || (n.y === 0 && n.x < 0)) n = { x: -n.x, y: -n.y };
  const c = middle(from, to);
  let bow = clamp(Math.hypot(to.x - from.x, to.y - from.y) * 0.16, 24, 70);
  // Between two other groups it would cross the first mate's face, so it runs under it.
  if (!from.home && !to.home && Math.sign(from.x) !== Math.sign(to.x))
    bow = Math.max(bow, 128 - (c.x * n.x + c.y * n.y));
  return { p: { x: c.x + n.x * bow, y: c.y + n.y * bow }, n };
}

/** 0..1 into a crossing's end; a still frame's end is over at once. */
export function moveEnd(draw: Pick<MoveDrawing, "move" | "now" | "still">): number {
  const { phase, endAt } = draw.move;
  if (phase !== "landing" && phase !== "returning") return 0;
  return draw.still ? 1 : clamp((draw.now - endAt) / CREW_MOVE.landMs);
}

/** How much of each seat's own look shows: what the crewmate leaves with, and what it lands into. */
export function ownLook(draw: Pick<MoveDrawing, "move" | "now" | "still">): {
  src: number;
  dst: number;
} {
  const arrived = easeMove(moveEnd(draw));
  const cooling = draw.still ? 0 : 1 - clamp((draw.now - draw.move.crossAt) / CREW_MOVE.coolMs);
  return {
    src: draw.move.phase === "returning" ? Math.max(cooling, arrived) : cooling,
    dst: draw.move.phase === "landing" ? arrived : 0,
  };
}

/** A crossing crewmate's two halves and the wires between them. */
export function moveWires(
  solid: WireSolid,
  draw: MoveDrawing,
): { strokes: MoveStroke[]; dots: MoveDot[] } {
  const { move, way, src, dst, spin, hop, now, still } = draw;
  const A = cornersOf(solid, { ...src, spin });
  const B = cornersOf(solid, { ...dst, spin });
  move.order ??= wireOrder(solid, A, unitToward(src, draw.to));
  const order = move.order;
  const [inkAlpha, inkLine, inkNode] = solid.ink;
  const t = now - move.crossAt;
  const ended = move.phase === "landing" || move.phase === "returning";
  const goal = move.phase === "landing" ? 1 : 0;
  const since = now - move.endAt;
  const own = ownLook(draw);
  const end = easeMove(moveEnd(draw));
  const side = src.x < dst.x ? 1 : -1;
  const bend = way.shared > 0 ? bendOf(draw.from, draw.to) : null;
  const thin = mix(1, CREW_MOVE.manyThin, way.thin);
  const strokes: MoveStroke[] = [];
  const flights: MoveStroke[] = [];
  const held = [new Set<number>(), new Set<number>()] as const;
  const seated = (at: readonly Corner[], of: MoveSide, look: number, i: number, j: number) => {
    const k = ((at[i] as Corner).k + (at[j] as Corner).k) / 2;
    const line = Math.max(1, Math.min(1.6, 1.4 * (of.size / 30)));
    return {
      alpha:
        clamp(0.4 + (k - 0.85) * 0.9, 0.35, 0.9) *
        mix(0.85, of.strength, look) *
        inkAlpha *
        of.alpha,
      width: mix(1.3, line, look) * inkLine,
      near: of.depth >= 0.5,
    };
  };
  for (const [n, [i, j]] of solid.e.entries()) {
    const turn = order[n] as number;
    let p = still ? (turn < 0.5 ? 1 : 0) : wireAt(t, turn);
    if (ended)
      p = still
        ? goal
        : mix(
            wireAt(move.endAt - move.crossAt, turn),
            goal,
            easeMove((since - turn * CREW_MOVE.endApartMs) / CREW_MOVE.endWireMs),
          );
    let a: { a: Pt; b: Pt } = { a: A[i] as Pt, b: A[j] as Pt };
    const b = { a: B[i] as Pt, b: B[j] as Pt };
    const out = hop ? hopAt(hop, n, solid.e.length) : 0;
    if (hop && out > 0.002) a = hoppedWire(a.a, a.b, hop, out, src.size);
    if (p <= 0.001) {
      held[0].add(i).add(j);
      const heat = src.work * own.src * (1 - hopCool(out));
      strokes.push({ ...a, heat, glow: 0, ...seated(A, src, own.src, i, j) });
      continue;
    }
    if (p >= 0.999) {
      held[1].add(i).add(j);
      strokes.push({ ...b, heat: dst.work * own.dst, glow: 0, ...seated(B, dst, own.dst, i, j) });
      continue;
    }
    const ma = middle(a.a, a.b);
    const mb = middle(b.a, b.b);
    const odd = n % 2 === 1;
    let c = alongArc(arcBetween(ma, mb, (odd ? side : -side) as 1 | -1), p);
    if (bend) {
      const lane = (odd ? 1 : -1) * 7 + (turn - 0.5) * 8;
      const q = 1 - p;
      const [i0, i1, i2] = [q * q * q, 3 * q * p, p * p * p];
      c = {
        x: mix(c.x, ma.x * i0 + (bend.p.x + bend.n.x * lane) * i1 + mb.x * i2, way.shared),
        y: mix(c.y, ma.y * i0 + (bend.p.y + bend.n.y * lane) * i1 + mb.y * i2, way.shared),
      };
    }
    const w = Math.sin(p * Math.PI);
    const angle =
      Math.atan2(mix(a.b.y - a.a.y, b.b.y - b.a.y, p), mix(a.b.x - a.a.x, b.b.x - b.a.x, p)) +
      easeMove(p) * TAU * (odd ? 1 : -1);
    const length = mix(
      Math.hypot(a.b.x - a.a.x, a.b.y - a.a.y),
      Math.hypot(b.b.x - b.a.x, b.b.y - b.a.y),
      p,
    );
    const half = (length / 2) * (1 + mix(0.5, 0.1, way.shared) * w);
    const dx = Math.cos(angle) * half;
    const dy = Math.sin(angle) * half;
    flights.push({
      a: { x: c.x - dx, y: c.y - dy },
      b: { x: c.x + dx, y: c.y + dy },
      heat: 0,
      glow: w,
      alpha: (0.55 + 0.4 * w) * thin * mix(src.alpha, dst.alpha, p),
      width: (1.1 + 0.5 * w) * thin,
      // In flight it passes behind the first mate; by either seat it lies with the crewmate there.
      near: p < 0.16 ? src.depth >= 0.5 : p > 0.84 ? dst.depth >= 0.5 : false,
    });
  }
  // Every corner keeps a dot on both sides, so each half shows the whole it belongs to.
  const dots: MoveDot[] = [];
  const count = solid.nodes ?? A.length;
  const opened = still ? 1 : easeMove(t / CREW_MOVE.coolMs);
  const sides = [
    [A, held[0], src, move.phase === "landing" ? 1 - end : 1, own.src],
    [B, held[1], dst, (move.phase === "returning" ? 1 - end : 1) * opened, own.dst],
  ] as const;
  for (const [at, wired, of, shown, look] of sides)
    for (let i = 0; i < count; i++) {
      const corner = at[i] as Corner;
      const whole = clamp(0.5 + (corner.k - 0.85) * 0.8, 0.5, 1) * of.strength;
      const alpha = mix(wired.has(i) ? 0.85 : 0.34, whole, look) * inkAlpha * shown * of.alpha;
      if (alpha <= 0.01) continue;
      dots.push({
        at: corner,
        r: mix(1.15 * inkNode * (of.size / 28) + 0.25, 1.2 * inkNode * (of.size / 28), look),
        heat: of.work * look,
        alpha,
        near: of.depth >= 0.5,
      });
    }
  return { strokes: [...strokes, ...flights], dots };
}

/** Points whose hull holds every wire in flight between two seats, for the canvas's own size. */
export function moveReach(draw: Pick<MoveDrawing, "from" | "to" | "way">, src: Pt, dst: Pt): Pt[] {
  const arcs = [arcBetween(src, dst, 1), arcBetween(src, dst, -1)];
  const points = arcs.flatMap((arc) => [arc.c1, arc.c2]);
  return draw.way.shared > 0 ? [...points, bendOf(draw.from, draw.to).p] : points;
}

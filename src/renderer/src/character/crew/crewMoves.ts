/**
 * A started task's move between two groups of the stage grouped by computer
 * (docs/crew-orbits.md, "A task that moves between computers"): where each
 * crewmate stands in its move, from what its record says and nothing else.
 * Pure, so the desktop's stage and both phones' scenes, which replay this
 * rule's own readings (scripts/generate-phone-scene.ts), read one rule.
 *
 * Landing and staying need no word of their own: a move lands when the
 * record places the task at its destination, and ends without landing when
 * the record names the move no more while the task stays where it was.
 */

export const CREW_MOVE = {
  /** A crossing plays at least this long before it may end, ms: a quick one still shows its wires leave. */
  goMs: 620,
  /** The wires' way home once a crossing ends, ms. */
  landMs: 1500,
  /** A wait's wires ease in, and back when it is called off, ms. */
  hopEaseMs: 420,
  /** A hop's whole round, ms, and how far behind the last each next wire starts, as a share of it. */
  hopMs: 2600,
  hopApart: 0.14,
  /** The share of a round a wire is out, and how far it lifts, glyphs. */
  hopOut: 0.72,
  hopReach: 1.25,
  /** A wire's round while its crewmate crosses: over, there, back, here. */
  wireMs: 8600,
  /** How far behind the first wire the last one leaves, as a share of that round. */
  wireApart: 0.62,
  /** The waiting body, and its warm wires, ease to the crossing's rest, ms. */
  settleMs: 750,
  coolMs: 900,
  /** Ending, the last wire starts this long after the first, and each takes this long, ms. */
  endApartMs: 750,
  endWireMs: 620,
  /** Moves on one way start and stop sharing its path, and thin from `manyFrom` up, over this, ms. */
  shareMs: 400,
  manyFrom: 4,
  manyThin: 0.72,
} as const;

export type CrewMovePhase = "waiting" | "crossing" | "landing" | "returning" | "folding";

/** A move as the record names it, its two ends as groups of the stage. */
export type CrewMoveSaid = { from: string; to: string; state: "waiting" | "moving" };

export type CrewMove = {
  id: string;
  from: string;
  to: string;
  phase: CrewMovePhase;
  /** When its wait began, null for a crossing the stage never saw wait. */
  askedAt: number | null;
  crossAt: number;
  endAt: number;
  /** How a crossing ends once it has played long enough. */
  ending: "land" | "stay" | null;
  /** Its wires' turns to leave, 0..1 by edge: settled as it first draws (./crewMoveWires.ts). */
  order?: readonly number[];
};

/** How far the moves between two groups have come into one shared path, and thinned. */
export type CrewMoveWay = { shared: number; thin: number };

/** What a moving crewmate's second seat is called: its own id, then this, which no task's id ends with. */
const SEAT = ">";
export const seatOf = (id: string): string => id + SEAT;
export const isSecondSeat = (id: string): boolean => id.endsWith(SEAT);
/** The crewmate a seat is for, whichever of its two it is. */
export const seatedIn = (seat: string): string =>
  isSecondSeat(seat) ? seat.slice(0, -SEAT.length) : seat;

/** Whether a move holds a seat in both its groups. */
export const holdsTwoSeats = (phase: CrewMovePhase): boolean =>
  phase !== "waiting" && phase !== "folding";

/** One name for the way between two groups, whichever way a move takes it. */
export const wayOf = (a: string, b: string): string => (a < b ? `${a}\n${b}` : `${b}\n${a}`);

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** 0..1, slow at both ends. */
export function easeMove(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

export class CrewMoves {
  private moves = new Map<string, CrewMove>();
  private at = new Map<string, string>();
  private said = new Map<string, CrewMoveSaid>();
  private ways = new Map<string, CrewMoveWay>();

  get size(): number {
    return this.moves.size;
  }

  of(id: string): CrewMove | undefined {
    return this.moves.get(id);
  }

  all(): CrewMove[] {
    return [...this.moves.values()];
  }

  /** The group across from the one a crewmate's record names, while its move holds a seat there. */
  otherSeat(id: string): string | undefined {
    const move = this.moves.get(id);
    if (!move || !holdsTwoSeats(move.phase)) return undefined;
    return this.at.get(id) === move.to ? move.from : move.to;
  }

  way(move: Pick<CrewMove, "from" | "to">): CrewMoveWay {
    return this.ways.get(wayOf(move.from, move.to)) ?? { shared: 0, thin: 0 };
  }

  /**
   * What a crewmate's record says now: the group it works in, and its move,
   * null for none or for one whose ends the stage cannot name. `opened` takes
   * a move that stood before the stage looked, as it stands, with no replay.
   */
  record(id: string, at: string, said: CrewMoveSaid | null, now: number, opened = false): void {
    this.at.set(id, at);
    const want = said && said.from === at && said.to !== at ? said : null;
    if (want) this.said.set(id, want);
    else this.said.delete(id);
    const move = this.moves.get(id);
    if (!move) {
      this.begin(id, now, opened);
      return;
    }
    if (at === move.to) {
      if (move.phase === "waiting" || move.phase === "folding") this.cross(move, now);
      if (move.phase === "crossing") move.ending = "land";
      else if (move.phase === "returning") this.drop(id, now);
      return;
    }
    if (at !== move.from || move.phase === "landing") {
      this.drop(id, now);
      return;
    }
    const same = want?.to === move.to ? want.state : undefined;
    if (move.phase === "waiting") {
      if (same === "moving") this.cross(move, now);
      else if (!same) {
        move.phase = "folding";
        move.endAt = now;
      }
    } else if (move.phase === "crossing") move.ending = same === "moving" ? null : "stay";
  }

  /** The crewmate left the stage: nothing of its move stays. */
  forget(id: string): void {
    this.moves.delete(id);
    this.at.delete(id);
    this.said.delete(id);
  }

  /** Every move goes at once, as when the stage is no longer grouped by computer. */
  clear(): void {
    this.moves.clear();
    this.at.clear();
    this.said.clear();
    this.ways.clear();
  }

  /** Ends what has played long enough; `still` has no motion to wait for. */
  step(now: number, still: boolean, elapsedMs: number): void {
    for (const move of this.all()) {
      if (
        move.phase === "crossing" &&
        move.ending &&
        (still || now - move.crossAt >= CREW_MOVE.goMs)
      ) {
        move.phase = move.ending === "land" ? "landing" : "returning";
        move.endAt = now;
      }
      const lasts =
        move.phase === "folding"
          ? CREW_MOVE.hopEaseMs
          : move.phase === "landing" || move.phase === "returning"
            ? CREW_MOVE.landMs
            : Number.POSITIVE_INFINITY;
      if (lasts !== Number.POSITIVE_INFINITY && (still || now - move.endAt >= lasts))
        this.drop(move.id, now);
    }
    this.stepWays(still, elapsedMs);
  }

  private stepWays(still: boolean, elapsedMs: number): void {
    const counts = new Map<string, number>();
    for (const move of this.moves.values()) {
      if (!holdsTwoSeats(move.phase)) continue;
      const key = wayOf(move.from, move.to);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const key of this.ways.keys()) if (!counts.has(key)) this.ways.delete(key);
    for (const [key, count] of counts) {
      const shared = count > 1 ? 1 : 0;
      const thin = count >= CREW_MOVE.manyFrom ? 1 : 0;
      const was = this.ways.get(key);
      const by = Math.max(0, elapsedMs) / CREW_MOVE.shareMs;
      this.ways.set(
        key,
        !was || still
          ? { shared, thin }
          : { shared: toward(was.shared, shared, by), thin: toward(was.thin, thin, by) },
      );
    }
  }

  private cross(move: CrewMove, now: number): void {
    move.phase = "crossing";
    move.crossAt = now;
    move.ending = null;
  }

  /** A move ends, and one the record has named since begins. */
  private drop(id: string, now: number): void {
    this.moves.delete(id);
    this.begin(id, now, false);
  }

  private begin(id: string, now: number, opened: boolean): void {
    const want = this.said.get(id);
    if (!want) return;
    const waits = want.state === "waiting";
    this.moves.set(id, {
      id,
      from: want.from,
      to: want.to,
      phase: waits ? "waiting" : "crossing",
      askedAt: waits ? now - (opened ? CREW_MOVE.hopEaseMs : 0) : null,
      crossAt: waits ? 0 : now - (opened ? CREW_MOVE.wireMs : 0),
      endAt: 0,
      ending: null,
    });
  }
}

function toward(from: number, to: number, by: number): number {
  return Math.abs(to - from) <= by ? to : from + Math.sign(to - from) * by;
}

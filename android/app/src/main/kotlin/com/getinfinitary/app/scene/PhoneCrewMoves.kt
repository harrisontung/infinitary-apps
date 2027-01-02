package com.getinfinitary.app.scene

import com.getinfinitary.kit.get
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlinx.serialization.json.JsonElement

/**
 * A started task's move between two groups while the crew are grouped by computer (docs/crew-orbits.md, "A task that moves
 * between computers"), as the desktop's crewMoves.ts and crewMoveWires.ts: where each crewmate stands in its move, from
 * what its record says and nothing else, and where its wires are. Times are milliseconds.
 */
class PhoneCrewMoves {
    /** The desktop's CREW_MOVE, in the scene's data. */
    class Tuning(json: JsonElement) {
        val goMs = json.d("goMs"); val landMs = json.d("landMs"); val hopEaseMs = json.d("hopEaseMs"); val hopMs = json.d("hopMs")
        val hopApart = json.d("hopApart"); val hopOut = json.d("hopOut"); val hopReach = json.d("hopReach"); val wireMs = json.d("wireMs")
        val wireApart = json.d("wireApart"); val settleMs = json.d("settleMs"); val coolMs = json.d("coolMs"); val endApartMs = json.d("endApartMs")
        val endWireMs = json.d("endWireMs"); val shareMs = json.d("shareMs"); val manyFrom = json.i("manyFrom"); val manyThin = json.d("manyThin")
    }
    enum class Phase { WAITING, CROSSING, LANDING, RETURNING, FOLDING }
    enum class Ending { LAND, STAY }

    /** A move as the record names it, its two ends as groups of the scene. */
    data class Said(val from: String, val to: String, val moving: Boolean)

    data class Move(
        val id: String, val from: String, val to: String, val phase: Phase,
        /** When its wait began, null for a crossing the scene never saw wait. */
        val askedAt: Double?,
        val crossAt: Double, val endAt: Double,
        /** How a crossing ends once it has played long enough. */
        val ending: Ending? = null,
        /** Its wires' turns to leave, 0 to 1 by edge, settled as it first draws. */
        val order: List<Double>? = null,
    )

    /** How far the moves between two groups have come into one shared path, and thinned. */
    data class Way(val shared: Double = 0.0, val thin: Double = 0.0)

    private val moves = HashMap<String, Move>()
    private val at = HashMap<String, String>()
    private val said = HashMap<String, Said>()
    private var ways: Map<String, Way> = emptyMap()

    val isEmpty get() = moves.isEmpty()

    /** Every move, in one order on every frame. */
    val all: List<Move> get() = moves.values.sortedBy { it.id }
    val ids: Set<String> get() = moves.keys.toSet()
    fun way(move: Move): Way = ways[wayOf(move.from, move.to)] ?: Way()

    /** The group across from the one a crewmate's record names, while its move holds a seat there. */
    fun otherSeat(id: String): String? {
        val move = moves[id]?.takeIf { twoSeats(it.phase) } ?: return null
        return if (at[id] == move.to) move.from else move.to
    }

    /**
     * What a crewmate's record says now: the group it works in, and its move. `opened` takes a move that stood before the
     * scene looked, as it stands, with no replay. Saying the same again changes nothing.
     */
    fun record(id: String, here: String, next: Said?, now: Double, opened: Boolean) {
        at[id] = here
        val want = next?.takeIf { it.from == here && it.to != here }
        if (want == null) said.remove(id) else said[id] = want
        var move = moves[id] ?: return begin(id, now, opened)
        if (here == move.to) {
            if (move.phase == Phase.WAITING || move.phase == Phase.FOLDING) move = cross(move, now)
            if (move.phase == Phase.CROSSING) move = move.copy(ending = Ending.LAND) else if (move.phase == Phase.RETURNING) return drop(id, now)
            moves[id] = move
            return
        }
        if (here != move.from || move.phase == Phase.LANDING) return drop(id, now)
        val same = want?.takeIf { it.to == move.to }
        if (move.phase == Phase.WAITING) {
            if (same?.moving == true) move = cross(move, now) else if (same == null) move = move.copy(phase = Phase.FOLDING, endAt = now)
        } else if (move.phase == Phase.CROSSING) move = move.copy(ending = if (same?.moving == true) null else Ending.STAY)
        moves[id] = move
    }

    /** The crewmate left the scene: nothing of its move stays. */
    fun forget(id: String) { moves.remove(id); at.remove(id); said.remove(id) }

    /** Every move goes at once, as when the crew are no longer grouped by computer. */
    fun clear() { moves.clear(); at.clear(); said.clear(); ways = emptyMap() }
    fun settle(order: List<Double>, id: String) { moves[id]?.let { moves[id] = it.copy(order = order) } }

    /** Ends what has played long enough; `still` has no motion to wait for. */
    fun step(now: Double, still: Boolean, elapsed: Double) {
        val t = tuning
        for (each in all) {
            var move = each
            if (move.phase == Phase.CROSSING && move.ending != null && (still || now - move.crossAt >= t.goMs)) {
                move = move.copy(phase = if (move.ending == Ending.LAND) Phase.LANDING else Phase.RETURNING, endAt = now)
                moves[move.id] = move
            }
            val lasts = when (move.phase) {
                Phase.FOLDING -> t.hopEaseMs
                Phase.LANDING, Phase.RETURNING -> t.landMs
                else -> continue
            }
            if (still || now - move.endAt >= lasts) drop(move.id, now)
        }
        val by = max(0.0, elapsed) / t.shareMs
        ways = moves.values.filter { twoSeats(it.phase) }.groupingBy { wayOf(it.from, it.to) }.eachCount().mapValues { (key, count) ->
            val shared = if (count > 1) 1.0 else 0.0; val thin = if (count >= t.manyFrom) 1.0 else 0.0
            val was = ways[key]
            if (was == null || still) Way(shared, thin) else Way(toward(was.shared, shared, by), toward(was.thin, thin, by))
        }
    }

    private fun cross(move: Move, now: Double) = move.copy(phase = Phase.CROSSING, crossAt = now, ending = null)

    /** A move ends, and one the record has named since begins. */
    private fun drop(id: String, now: Double) { moves.remove(id); begin(id, now, false) }
    private fun begin(id: String, now: Double, opened: Boolean) {
        val want = said[id] ?: return
        moves[id] = Move(
            id, want.from, want.to, if (want.moving) Phase.CROSSING else Phase.WAITING,
            if (want.moving) null else now - (if (opened) tuning.hopEaseMs else 0.0),
            if (want.moving) now - (if (opened) tuning.wireMs else 0.0) else 0.0, 0.0,
        )
    }

    /** A corner on screen, and how near it is, 1 at the glyph's middle. */
    class Corner(val point: Pt, val k: Double)

    /** A waiting crewmate's hop, as its frame carries it. */
    class Hop(
        /** 0 to 1: how far the hops have come in, or are still to go once called off. */
        val k: Double,
        /** Rounds since the wait began; null on a still frame, which holds three wires out. */
        val beat: Double?,
        /** The way to its destination, of length one. */
        val toward: Pt,
        val seed: Double,
    )

    /** One side of a crossing: the crewmate's seat there, as the frame draws it. */
    class Side(val point: Pt, val size: Double, val alpha: Double, val work: Double, val strength: Double)

    /** A group's center, and whether it is the first mate's own. */
    class Group(val point: Pt, val home: Boolean)
    class Drawing(
        val move: Move, val way: Way, val spin: Double, val from: Group, val to: Group, val hop: Hop?, val now: Double, val still: Boolean,
    )
    class Stroke(val a: Pt, val b: Pt, val heat: Double, val glow: Double, val alpha: Double, val width: Double)
    class Dot(val at: Pt, val r: Double, val heat: Double, val alpha: Double)

    companion object {
        val tuning: Tuning get() = CharacterCatalog.shared.move
        fun twoSeats(phase: Phase) = phase != Phase.WAITING && phase != Phase.FOLDING
        fun wayOf(a: String, b: String) = if (a < b) "$a\n$b" else "$b\n$a"

        private fun toward(from: Double, to: Double, by: Double) = if (abs(to - from) <= by) to else from + if (to > from) by else -by
        private fun ease(t: Double) = easeInOut(clamp01(t))
        private fun mix(a: Double, b: Double, t: Double) = a + (b - a) * t
        private fun clamp(v: Double, low: Double, high: Double) = max(low, min(high, v))
        private fun middle(a: Pt, b: Pt) = Pt((a.x + b.x) / 2, (a.y + b.y) / 2)

        /** A crewmate's corners on screen, as `PhoneCrewPainter.draw` turns its solid. */
        fun corners(solid: CharacterCatalog.Solid, at: Pt, size: Double, spin: Double): List<Corner> {
            val ca = cos(spin); val sa = sin(spin); val cb = cos(spin * 0.6); val sb = sin(spin * 0.6); val r = size * 0.4
            return solid.v.map { v ->
                val x = v[0] * ca - v[2] * sa; val z = v[0] * sa + v[2] * ca; val k = 3 / (3 - (v[1] * sb + z * cb))
                Corner(Pt(at.x + x * k * r, at.y + (v[1] * cb - z * sb) * k * r), k)
            }
        }

        /** A number of its own for each task, 0 to 1, the same on every app. */
        fun seed(id: String): Double = id.fold(7) { h, c -> (h * 31 + c.code) % 65521 } / 65521.0

        fun hop(move: Move, toward: Pt, now: Double, still: Boolean): Hop? {
            val askedAt = move.askedAt ?: return null
            val t = tuning; val into = if (still) 1.0 else ease((now - askedAt) / t.hopEaseMs)
            val settled = when (move.phase) {
                Phase.WAITING -> 0.0
                Phase.FOLDING -> ease((now - move.endAt) / t.hopEaseMs)
                else -> ease((now - move.crossAt) / t.settleMs)
            }
            val k = if (move.phase != Phase.WAITING && still) 0.0 else into * (1 - settled)
            return if (k <= 0) null else Hop(k, if (still) null else (now - askedAt) / t.hopMs, toward, seed(move.id))
        }

        /** How far out edge `n` of `edges` is on its hop, 0 to 1. */
        fun hopAt(hop: Hop, n: Int, edges: Int): Double {
            for (j in 0 until 3) {
                val t = hop.beat?.let { it - j * tuning.hopApart } ?: (0.42 + j * 0.09)
                if (t < 0) continue
                val turn = if (hop.beat == null) 0 else t.toInt()
                if ((turn * 7 + j * 5 + (hop.seed * 31).toInt()) % edges != n) continue
                val x = clamp01((t - turn) / tuning.hopOut)
                return max(0.0, sin(x * PI)).pow(0.8) * (1 - j * 0.16) * hop.k
            }
            return 0.0
        }

        /** A wire lifted `out` of its way off the body toward the destination, turning half round as it goes. */
        fun hopped(a: Pt, b: Pt, hop: Hop, out: Double, size: Double): Pair<Pt, Pt> {
            val c = middle(a, b); val reach = size * tuning.hopReach * out; val co = cos(out * PI); val si = sin(out * PI)
            val x = c.x + hop.toward.x * reach; val y = c.y + hop.toward.y * reach; val dx = (b.x - a.x) / 2; val dy = (b.y - a.y) / 2
            val rx = dx * co - dy * si; val ry = dx * si + dy * co
            return Pt(x - rx, y - ry) to Pt(x + rx, y + ry)
        }

        /** How much of a hopping wire's own heat has gone, 0 to 1. */
        fun hopCool(out: Double): Double = clamp01(out * 2.2)

        /** Where a wire is on its round, 0 here and 1 there. */
        private fun wireAt(t: Double, turn: Double): Double {
            val local = t / tuning.wireMs - turn * tuning.wireApart
            if (local <= 0) return 0.0
            val p = local % 1
            return if (p < 0.13) ease(p / 0.13) else if (p < 0.5) 1.0 else if (p < 0.63) 1 - ease((p - 0.5) / 0.13) else 0.0
        }

        /** The wires' turns to leave: those nearest the destination first. */
        fun order(solid: CharacterCatalog.Solid, at: List<Corner>, toward: Pt): List<Double> {
            // Rounded, so two apps whose last digits differ still agree on a tie.
            val along = solid.e.map { e ->
                val a = at[e[0]].point; val b = at[e[1]].point
                floor(((a.x + b.x) * toward.x + (a.y + b.y) * toward.y) * 1000 + 0.5)
            }
            val order = DoubleArray(solid.e.size)
            for ((i, n) in along.indices.sortedWith(compareBy({ -along[it] }, { it })).withIndex()) order[n] = (i + 0.5) / solid.e.size
            return order.asList()
        }

        fun unit(a: Pt, b: Pt): Pt {
            val d = hypot(b.x - a.x, b.y - a.y)
            return if (d > 0) Pt((b.x - a.x) / d, (b.y - a.y) / d) else Pt(1.0, 0.0)
        }

        /** Where the wires of several moves run together: a bend under the straight way between two groups. */
        private fun bend(from: Group, to: Group): Pair<Pt, Pt> {
            val u = unit(from.point, to.point)
            var n = Pt(-u.y, u.x)
            if (n.y < 0 || (n.y == 0.0 && n.x < 0)) n = Pt(-n.x, -n.y)
            val c = middle(from.point, to.point)
            var bow = clamp(hypot(to.point.x - from.point.x, to.point.y - from.point.y) * 0.16, 24.0, 70.0)
            // Between two other groups it would cross the first mate's face, so it runs under it.
            if (!from.home && !to.home && (from.point.x < 0) != (to.point.x < 0)) bow = max(bow, 128 - (c.x * n.x + c.y * n.y))
            return Pt(c.x + n.x * bow, c.y + n.y * bow) to n
        }

        /** The point `s` of the way along the desktop's arcBetween, which bends to `side`. */
        private fun arc(a: Pt, b: Pt, side: Double, s: Double): Pt {
            val dx = b.x - a.x; val dy = b.y - a.y; val swing = side * 0.8; val q = 1 - s
            val first = Pt(a.x + (dx * cos(swing) - dy * sin(swing)) * 0.38, a.y + (dy * cos(swing) + dx * sin(swing)) * 0.38)
            val second = Pt(b.x - dx * 0.22 - dy * side * 0.1, b.y - dy * 0.22 + dx * side * 0.1)
            val w0 = q * q * q; val w1 = 3 * q * q * s; val w2 = 3 * q * s * s; val w3 = s * s * s
            return Pt(w0 * a.x + w1 * first.x + w2 * second.x + w3 * b.x, w0 * a.y + w1 * first.y + w2 * second.y + w3 * b.y)
        }

        private fun ended(move: Move) = move.phase == Phase.LANDING || move.phase == Phase.RETURNING

        /** 0 to 1 into a crossing's end; a still frame's end is over at once. */
        private fun end(draw: Drawing): Double =
            if (!ended(draw.move)) 0.0 else if (draw.still) 1.0 else clamp01((draw.now - draw.move.endAt) / tuning.landMs)

        /** How much of each seat's own look shows: what the crewmate leaves with, and what it lands into. */
        fun ownLook(draw: Drawing): Pair<Double, Double> {
            val arrived = ease(end(draw)); val cooling = if (draw.still) 0.0 else 1 - clamp01((draw.now - draw.move.crossAt) / tuning.coolMs)
            return (if (draw.move.phase == Phase.RETURNING) max(cooling, arrived) else cooling) to (if (draw.move.phase == Phase.LANDING) arrived else 0.0)
        }

        /** A crossing crewmate's two halves and the wires between them. */
        fun wires(solid: CharacterCatalog.Solid, draw: Drawing, src: Side, dst: Side): Pair<List<Stroke>, List<Dot>> {
            val t = tuning; val move = draw.move; val still = draw.still; val shared = draw.way.shared
            val here = corners(solid, src.point, src.size, draw.spin); val there = corners(solid, dst.point, dst.size, draw.spin)
            val order = move.order ?: order(solid, here, unit(src.point, draw.to.point))
            val (inkAlpha, inkLine, inkNode) = solid.ink
            val goal = if (move.phase == Phase.LANDING) 1.0 else 0.0
            val (ownSrc, ownDst) = ownLook(draw); val end = ease(end(draw)); val side = if (src.point.x < dst.point.x) 1.0 else -1.0
            val bend = if (shared > 0) bend(draw.from, draw.to) else null; val thin = mix(1.0, t.manyThin, draw.way.thin)
            val strokes = ArrayList<Stroke>(); val flights = ArrayList<Stroke>(); val heldHere = HashSet<Int>(); val heldThere = HashSet<Int>()
            fun seated(a: Pt, b: Pt, at: List<Corner>, of: Side, look: Double, heat: Double, edge: List<Int>): Stroke {
                val k = (at[edge[0]].k + at[edge[1]].k) / 2; val line = clamp(1.4 * of.size / 30, 1.0, 1.6)
                return Stroke(
                    a, b, heat, 0.0, clamp(0.4 + (k - 0.85) * 0.9, 0.35, 0.9) * mix(0.85, of.strength, look) * inkAlpha * of.alpha,
                    mix(1.3, line, look) * inkLine,
                )
            }
            for ((n, edge) in solid.e.withIndex()) {
                val (i, j) = edge; val turn = order[n]
                var p = if (still) (if (turn < 0.5) 1.0 else 0.0) else wireAt(draw.now - move.crossAt, turn)
                if (ended(move)) {
                    p = if (still) goal else mix(wireAt(move.endAt - move.crossAt, turn), goal, ease((draw.now - move.endAt - turn * t.endApartMs) / t.endWireMs))
                }
                var a = here[i].point to here[j].point
                val b = there[i].point to there[j].point; val out = draw.hop?.let { hopAt(it, n, solid.e.size) } ?: 0.0
                if (draw.hop != null && out > 0.002) a = hopped(a.first, a.second, draw.hop, out, src.size)
                if (p <= 0.001) {
                    heldHere += i; heldHere += j
                    strokes += seated(a.first, a.second, here, src, ownSrc, src.work * ownSrc * (1 - hopCool(out)), edge)
                    continue
                }
                if (p >= 0.999) {
                    heldThere += i; heldThere += j
                    strokes += seated(b.first, b.second, there, dst, ownDst, dst.work * ownDst, edge)
                    continue
                }
                val ma = middle(a.first, a.second); val mb = middle(b.first, b.second); val odd = n % 2 == 1
                var c = arc(ma, mb, if (odd) side else -side, p)
                if (bend != null) {
                    val (at, along) = bend
                    val lane = (if (odd) 1.0 else -1.0) * 7 + (turn - 0.5) * 8; val q = 1 - p
                    val i0 = q * q * q; val i1 = 3 * q * p; val i2 = p * p * p
                    c = Pt(
                        mix(c.x, ma.x * i0 + (at.x + along.x * lane) * i1 + mb.x * i2, shared),
                        mix(c.y, ma.y * i0 + (at.y + along.y * lane) * i1 + mb.y * i2, shared),
                    )
                }
                val w = sin(p * PI)
                val angle = atan2(mix(a.second.y - a.first.y, b.second.y - b.first.y, p), mix(a.second.x - a.first.x, b.second.x - b.first.x, p)) +
                    ease(p) * 2 * PI * (if (odd) 1 else -1)
                val length = mix(
                    hypot(a.second.x - a.first.x, a.second.y - a.first.y), hypot(b.second.x - b.first.x, b.second.y - b.first.y), p,
                )
                val half = length / 2 * (1 + mix(0.5, 0.1, shared) * w); val dx = cos(angle) * half; val dy = sin(angle) * half
                flights += Stroke(
                    Pt(c.x - dx, c.y - dy), Pt(c.x + dx, c.y + dy), 0.0, w,
                    (0.55 + 0.4 * w) * thin * mix(src.alpha, dst.alpha, p), (1.1 + 0.5 * w) * thin,
                )
            }
            // Every corner keeps a dot on both sides, so each half shows the whole it belongs to.
            val dots = ArrayList<Dot>()
            val opened = if (still) 1.0 else ease((draw.now - move.crossAt) / t.coolMs)
            fun dots(at: List<Corner>, wired: Set<Int>, of: Side, shown: Double, look: Double) {
                for (i in 0 until (solid.nodes ?: at.size)) {
                    val whole = clamp(0.5 + (at[i].k - 0.85) * 0.8, 0.5, 1.0) * of.strength
                    val alpha = mix(if (i in wired) 0.85 else 0.34, whole, look) * inkAlpha * shown * of.alpha
                    if (alpha <= 0.01) continue
                    val node = inkNode * (of.size / 28)
                    dots += Dot(at[i].point, mix(1.15 * node + 0.25, 1.2 * node, look), of.work * look, alpha)
                }
            }
            dots(here, heldHere, src, if (move.phase == Phase.LANDING) 1 - end else 1.0, ownSrc)
            dots(there, heldThere, dst, (if (move.phase == Phase.RETURNING) 1 - end else 1.0) * opened, ownDst)
            return (strokes + flights) to dots
        }
    }
}

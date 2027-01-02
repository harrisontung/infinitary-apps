import Foundation

/// A started task's move between two groups while the crew are grouped by computer (docs/crew-orbits.md, "A task that
/// moves between computers"), as the desktop's crewMoves.ts and crewMoveWires.ts: where each crewmate stands in its
/// move, from what its record says and nothing else, and where its wires are. Times are milliseconds.
struct PhoneCrewMoves {
    /// The desktop's CREW_MOVE, in the scene's data.
    struct Tuning: Decodable, Sendable {
        let goMs, landMs, hopEaseMs, hopMs, hopApart, hopOut, hopReach, wireMs, wireApart, settleMs, coolMs, endApartMs, endWireMs, shareMs: Double
        let manyFrom: Int
        let manyThin: Double
    }
    static var tuning: Tuning { CharacterCatalog.shared.move }
    enum Phase: String, Sendable { case waiting, crossing, landing, returning, folding }
    /// A move as the record names it, its two ends as groups of the scene.
    struct Said: Equatable, Sendable { let from: String, to: String, moving: Bool }
    struct Move: Sendable {
        let id: String, from: String, to: String
        var phase: Phase
        /// When its wait began, nil for a crossing the scene never saw wait.
        var askedAt: Double?
        var crossAt: Double, endAt: Double
        /// How a crossing ends once it has played long enough.
        var ending: Ending?
        /// Its wires' turns to leave, 0 to 1 by edge, settled as it first draws.
        var order: [Double]?
    }
    enum Ending: Sendable { case land, stay }
    /// How far the moves between two groups have come into one shared path, and thinned.
    struct Way: Sendable { var shared = 0.0, thin = 0.0 }

    private var moves: [String: Move] = [:]
    private var at: [String: String] = [:]
    private var said: [String: Said] = [:]
    private var ways: [String: Way] = [:]

    var isEmpty: Bool { moves.isEmpty }
    /// Every move, in one order on every frame.
    var all: [Move] { moves.values.sorted { $0.id < $1.id } }
    var ids: Dictionary<String, Move>.Keys { moves.keys }
    func of(_ id: String) -> Move? { moves[id] }
    func way(_ move: Move) -> Way { ways[Self.wayOf(move.from, move.to)] ?? Way() }
    static func twoSeats(_ phase: Phase) -> Bool { phase != .waiting && phase != .folding }
    static func wayOf(_ a: String, _ b: String) -> String { a < b ? a + "\n" + b : b + "\n" + a }

    /// The group across from the one a crewmate's record names, while its move holds a seat there.
    func otherSeat(_ id: String) -> String? {
        guard let move = moves[id], Self.twoSeats(move.phase) else { return nil }
        return at[id] == move.to ? move.from : move.to
    }

    /// What a crewmate's record says now: the group it works in, and its move. `opened` takes a move that stood before
    /// the scene looked, as it stands, with no replay. Saying the same again changes nothing.
    mutating func record(_ id: String, at here: String, said next: Said?, now: Double, opened: Bool) {
        at[id] = here
        let want = next.flatMap { $0.from == here && $0.to != here ? $0 : nil }
        said[id] = want
        guard var move = moves[id] else { begin(id, now: now, opened: opened); return }
        if here == move.to {
            if move.phase == .waiting || move.phase == .folding { Self.cross(&move, now) }
            if move.phase == .crossing { move.ending = .land } else if move.phase == .returning { drop(id, now: now); return }
            moves[id] = move
            return
        }
        if here != move.from || move.phase == .landing { drop(id, now: now); return }
        let same = want?.to == move.to ? want : nil
        if move.phase == .waiting {
            if same?.moving == true { Self.cross(&move, now) } else if same == nil { move.phase = .folding; move.endAt = now }
        } else if move.phase == .crossing { move.ending = same?.moving == true ? nil : .stay }
        moves[id] = move
    }
    /// The crewmate left the scene: nothing of its move stays.
    mutating func forget(_ id: String) { moves[id] = nil; at[id] = nil; said[id] = nil }
    /// Every move goes at once, as when the crew are no longer grouped by computer.
    mutating func clear() { self = PhoneCrewMoves() }
    mutating func settle(order: [Double], of id: String) { moves[id]?.order = order }

    /// Ends what has played long enough; `still` has no motion to wait for.
    mutating func step(now: Double, still: Bool, elapsed: Double) {
        let t = Self.tuning
        for var move in all {
            if move.phase == .crossing, let ending = move.ending, still || now - move.crossAt >= t.goMs {
                move.phase = ending == .land ? .landing : .returning
                move.endAt = now
                moves[move.id] = move
            }
            let lasts = move.phase == .folding ? t.hopEaseMs : move.phase == .landing || move.phase == .returning ? t.landMs : nil
            if let lasts, still || now - move.endAt >= lasts { drop(move.id, now: now) }
        }
        var counts: [String: Int] = [:]
        for move in moves.values where Self.twoSeats(move.phase) { counts[Self.wayOf(move.from, move.to), default: 0] += 1 }
        ways = ways.filter { counts[$0.key] != nil }
        let by = max(0, elapsed) / t.shareMs
        for (key, count) in counts {
            let shared = count > 1 ? 1.0 : 0, thin = count >= t.manyFrom ? 1.0 : 0
            guard let was = ways[key], !still else { ways[key] = Way(shared: shared, thin: thin); continue }
            ways[key] = Way(shared: Self.toward(was.shared, shared, by), thin: Self.toward(was.thin, thin, by))
        }
    }
    private static func cross(_ move: inout Move, _ now: Double) { move.phase = .crossing; move.crossAt = now; move.ending = nil }
    /// A move ends, and one the record has named since begins.
    private mutating func drop(_ id: String, now: Double) { moves[id] = nil; begin(id, now: now, opened: false) }
    private mutating func begin(_ id: String, now: Double, opened: Bool) {
        guard let want = said[id] else { return }
        let t = Self.tuning
        moves[id] = Move(id: id, from: want.from, to: want.to, phase: want.moving ? .crossing : .waiting,
                         askedAt: want.moving ? nil : now - (opened ? t.hopEaseMs : 0),
                         crossAt: want.moving ? now - (opened ? t.wireMs : 0) : 0, endAt: 0, ending: nil)
    }
    private static func toward(_ from: Double, _ to: Double, _ by: Double) -> Double {
        abs(to - from) <= by ? to : from + (to > from ? by : -by)
    }
}

/// Where a moving crewmate's wires and corners are, as the desktop's crewMoveWires.ts.
extension PhoneCrewMoves {
    /// A corner on screen, and how near it is, 1 at the glyph's middle.
    struct Corner { let point: CGPoint; let k: Double }
    /// A waiting crewmate's hop, as its frame carries it.
    struct Hop: Sendable {
        /// 0 to 1: how far the hops have come in, or are still to go once called off.
        let k: Double
        /// Rounds since the wait began; nil on a still frame, which holds three wires out.
        let beat: Double?
        /// The way to its destination, of length one.
        let toward: CGPoint
        let seed: Double
    }
    /// One side of a crossing: the crewmate's seat there, as the frame draws it.
    struct Side { let point: CGPoint; let size, alpha, work, strength: Double }
    /// A group's center, and whether it is the first mate's own.
    struct Group: Sendable { let point: CGPoint; let home: Bool }
    struct Drawing: Sendable {
        let move: Move, way: Way
        let spin: Double
        let from: Group, to: Group
        let hop: Hop?
        let now: Double, still: Bool
    }
    struct Stroke { let a, b: CGPoint; let heat, glow, alpha, width: Double }
    struct Dot { let at: CGPoint; let r, heat, alpha: Double }

    static func ease(_ t: Double) -> Double { easeInOut(clamp01(t)) }
    private static func mix(_ a: Double, _ b: Double, _ t: Double) -> Double { a + (b - a) * t }
    private static func clamp(_ v: Double, _ low: Double, _ high: Double) -> Double { max(low, min(high, v)) }
    private static func middle(_ a: CGPoint, _ b: CGPoint) -> CGPoint { CGPoint(x: (a.x + b.x) / 2, y: (a.y + b.y) / 2) }

    /// A crewmate's corners on screen, as `PhoneCrewPainter.draw` turns its solid.
    static func corners(_ solid: CharacterCatalog.Solid, at point: CGPoint, size: Double, spin: Double) -> [Corner] {
        let (ca, sa, cb, sb) = (cos(spin), sin(spin), cos(spin * 0.6), sin(spin * 0.6)), r = size * 0.4
        return solid.v.map { v in
            let x = v[0] * ca - v[2] * sa, z = v[0] * sa + v[2] * ca, k = 3 / (3 - (v[1] * sb + z * cb))
            return Corner(point: CGPoint(x: point.x + x * k * r, y: point.y + (v[1] * cb - z * sb) * k * r), k: k)
        }
    }
    /// A number of its own for each task, 0 to 1, the same on every app.
    static func seed(_ id: String) -> Double { Double(id.utf16.reduce(7) { ($0 * 31 + Int($1)) % 65521 }) / 65521 }

    static func hop(_ move: Move, toward: CGPoint, now: Double, still: Bool) -> Hop? {
        guard let askedAt = move.askedAt else { return nil }
        let t = tuning, into = still ? 1 : ease((now - askedAt) / t.hopEaseMs)
        let settled = move.phase == .waiting ? 0 : move.phase == .folding ? ease((now - move.endAt) / t.hopEaseMs) : ease((now - move.crossAt) / t.settleMs)
        let k = move.phase != .waiting && still ? 0 : into * (1 - settled)
        return k <= 0 ? nil : Hop(k: k, beat: still ? nil : (now - askedAt) / t.hopMs, toward: toward, seed: seed(move.id))
    }
    /// How far out edge `n` of `edges` is on its hop, 0 to 1.
    static func hopAt(_ hop: Hop, _ n: Int, _ edges: Int) -> Double {
        for j in 0..<3 {
            let t = hop.beat.map { $0 - Double(j) * tuning.hopApart } ?? 0.42 + Double(j) * 0.09
            if t < 0 { continue }
            let turn = hop.beat == nil ? 0 : Int(t)
            if (turn * 7 + j * 5 + Int(hop.seed * 31)) % edges != n { continue }
            let x = clamp01((t - Double(turn)) / tuning.hopOut)
            return pow(max(0, sin(x * .pi)), 0.8) * (1 - Double(j) * 0.16) * hop.k
        }
        return 0
    }
    /// A wire lifted `out` of its way off the body toward the destination, turning half round as it goes.
    static func hopped(_ a: CGPoint, _ b: CGPoint, _ hop: Hop, out: Double, size: Double) -> (a: CGPoint, b: CGPoint) {
        let c = middle(a, b), reach = size * tuning.hopReach * out, co = cos(out * .pi), si = sin(out * .pi)
        let x = c.x + hop.toward.x * reach, y = c.y + hop.toward.y * reach, dx = (b.x - a.x) / 2, dy = (b.y - a.y) / 2
        let rx = dx * co - dy * si, ry = dx * si + dy * co
        return (CGPoint(x: x - rx, y: y - ry), CGPoint(x: x + rx, y: y + ry))
    }
    /// How much of a hopping wire's own heat has gone, 0 to 1.
    static func hopCool(_ out: Double) -> Double { clamp01(out * 2.2) }

    /// Where a wire is on its round, 0 here and 1 there.
    static func wireAt(_ t: Double, _ turn: Double) -> Double {
        let local = t / tuning.wireMs - turn * tuning.wireApart
        if local <= 0 { return 0 }
        let p = local.truncatingRemainder(dividingBy: 1)
        return p < 0.13 ? ease(p / 0.13) : p < 0.5 ? 1 : p < 0.63 ? 1 - ease((p - 0.5) / 0.13) : 0
    }
    /// The wires' turns to leave: those nearest the destination first.
    static func order(_ solid: CharacterCatalog.Solid, at: [Corner], toward: CGPoint) -> [Double] {
        // Rounded, so two apps whose last digits differ still agree on a tie.
        let along = solid.e.enumerated().map { n, e -> (n: Int, d: Double) in
            let a = at[e[0]].point, b = at[e[1]].point
            return (n, ((Double(a.x + b.x) * Double(toward.x) + Double(a.y + b.y) * Double(toward.y)) * 1000 + 0.5).rounded(.down))
        }
        var order = [Double](repeating: 0, count: solid.e.count)
        for (i, edge) in along.sorted(by: { $0.d == $1.d ? $0.n < $1.n : $0.d > $1.d }).enumerated() {
            order[edge.n] = (Double(i) + 0.5) / Double(solid.e.count)
        }
        return order
    }
    static func unit(_ a: CGPoint, _ b: CGPoint) -> CGPoint {
        let d = hypot(b.x - a.x, b.y - a.y)
        return d > 0 ? CGPoint(x: (b.x - a.x) / d, y: (b.y - a.y) / d) : CGPoint(x: 1, y: 0)
    }
    /// Where the wires of several moves run together: a bend under the straight way between two groups.
    static func bend(_ from: Group, _ to: Group) -> (p: CGPoint, n: CGPoint) {
        let u = unit(from.point, to.point)
        var n = CGPoint(x: -u.y, y: u.x)
        if n.y < 0 || (n.y == 0 && n.x < 0) { n = CGPoint(x: -n.x, y: -n.y) }
        let c = middle(from.point, to.point)
        var bow = clamp(hypot(to.point.x - from.point.x, to.point.y - from.point.y) * 0.16, 24, 70)
        // Between two other groups it would cross the first mate's face, so it runs under it.
        if !from.home, !to.home, (from.point.x < 0) != (to.point.x < 0) { bow = max(bow, 128 - (c.x * n.x + c.y * n.y)) }
        return (CGPoint(x: c.x + n.x * bow, y: c.y + n.y * bow), n)
    }
    /// The point `s` of the way along the desktop's arcBetween, which bends to `side`.
    static func arc(_ a: CGPoint, _ b: CGPoint, side: Double, at s: Double) -> CGPoint {
        let dx = Double(b.x - a.x), dy = Double(b.y - a.y), swing = side * 0.8, q = 1 - s
        let first = CGPoint(x: a.x + (dx * cos(swing) - dy * sin(swing)) * 0.38, y: a.y + (dy * cos(swing) + dx * sin(swing)) * 0.38)
        let second = CGPoint(x: b.x - dx * 0.22 - dy * side * 0.1, y: b.y - dy * 0.22 + dx * side * 0.1)
        let (w0, w1, w2, w3) = (q * q * q, 3 * q * q * s, 3 * q * s * s, s * s * s)
        return CGPoint(x: w0 * a.x + w1 * first.x + w2 * second.x + w3 * b.x, y: w0 * a.y + w1 * first.y + w2 * second.y + w3 * b.y)
    }
    /// 0 to 1 into a crossing's end; a still frame's end is over at once.
    private static func end(_ draw: Drawing) -> Double {
        guard draw.move.phase == .landing || draw.move.phase == .returning else { return 0 }
        return draw.still ? 1 : clamp01((draw.now - draw.move.endAt) / tuning.landMs)
    }
    /// How much of each seat's own look shows: what the crewmate leaves with, and what it lands into.
    static func ownLook(_ draw: Drawing) -> (src: Double, dst: Double) {
        let arrived = ease(end(draw)), cooling = draw.still ? 0 : 1 - clamp01((draw.now - draw.move.crossAt) / tuning.coolMs)
        return (draw.move.phase == .returning ? max(cooling, arrived) : cooling, draw.move.phase == .landing ? arrived : 0)
    }
    /// A crossing crewmate's two halves and the wires between them.
    static func wires(_ solid: CharacterCatalog.Solid, _ draw: Drawing, src: Side, dst: Side) -> (strokes: [Stroke], dots: [Dot]) {
        let t = tuning, move = draw.move, still = draw.still, shared = draw.way.shared
        let here = corners(solid, at: src.point, size: src.size, spin: draw.spin), there = corners(solid, at: dst.point, size: dst.size, spin: draw.spin)
        let order = move.order ?? self.order(solid, at: here, toward: unit(src.point, draw.to.point))
        let (inkAlpha, inkLine, inkNode) = (solid.ink[0], solid.ink[1], solid.ink[2])
        let ended = move.phase == .landing || move.phase == .returning, goal = move.phase == .landing ? 1.0 : 0
        let own = ownLook(draw), end = ease(self.end(draw)), side = src.point.x < dst.point.x ? 1.0 : -1
        let bend = shared > 0 ? self.bend(draw.from, draw.to) : nil, thin = mix(1, t.manyThin, draw.way.thin)
        var strokes: [Stroke] = [], flights: [Stroke] = [], held = (Set<Int>(), Set<Int>())
        func seated(_ a: CGPoint, _ b: CGPoint, _ at: [Corner], _ of: Side, _ look: Double, heat: Double, _ edge: [Int]) -> Stroke {
            let k = (at[edge[0]].k + at[edge[1]].k) / 2, line = clamp(1.4 * of.size / 30, 1, 1.6)
            return Stroke(a: a, b: b, heat: heat, glow: 0, alpha: clamp(0.4 + (k - 0.85) * 0.9, 0.35, 0.9) * mix(0.85, of.strength, look) * inkAlpha * of.alpha,
                          width: mix(1.3, line, look) * inkLine)
        }
        for (n, edge) in solid.e.enumerated() {
            let (i, j) = (edge[0], edge[1]), turn = order[n]
            var p = still ? (turn < 0.5 ? 1.0 : 0) : wireAt(draw.now - move.crossAt, turn)
            if ended {
                p = still ? goal : mix(wireAt(move.endAt - move.crossAt, turn), goal, ease((draw.now - move.endAt - turn * t.endApartMs) / t.endWireMs))
            }
            var a = (a: here[i].point, b: here[j].point)
            let b = (a: there[i].point, b: there[j].point), out = draw.hop.map { hopAt($0, n, solid.e.count) } ?? 0
            if let hop = draw.hop, out > 0.002 { a = hopped(a.a, a.b, hop, out: out, size: src.size) }
            if p <= 0.001 {
                held.0.formUnion([i, j])
                strokes.append(seated(a.a, a.b, here, src, own.src, heat: src.work * own.src * (1 - hopCool(out)), edge))
                continue
            }
            if p >= 0.999 {
                held.1.formUnion([i, j])
                strokes.append(seated(b.a, b.b, there, dst, own.dst, heat: dst.work * own.dst, edge))
                continue
            }
            let ma = middle(a.a, a.b), mb = middle(b.a, b.b), odd = n % 2 == 1
            var c = arc(ma, mb, side: odd ? side : -side, at: p)
            if let bend {
                let lane = (odd ? 1.0 : -1) * 7 + (turn - 0.5) * 8, q = 1 - p
                let (i0, i1, i2) = (q * q * q, 3 * q * p, p * p * p)
                c = CGPoint(x: mix(c.x, ma.x * i0 + (bend.p.x + bend.n.x * lane) * i1 + mb.x * i2, shared),
                            y: mix(c.y, ma.y * i0 + (bend.p.y + bend.n.y * lane) * i1 + mb.y * i2, shared))
            }
            let w = sin(p * .pi)
            let angle = atan2(mix(a.b.y - a.a.y, b.b.y - b.a.y, p), mix(a.b.x - a.a.x, b.b.x - b.a.x, p)) + ease(p) * 2 * .pi * (odd ? 1 : -1)
            let length = mix(hypot(a.b.x - a.a.x, a.b.y - a.a.y), hypot(b.b.x - b.a.x, b.b.y - b.a.y), p)
            let half = length / 2 * (1 + mix(0.5, 0.1, shared) * w), dx = cos(angle) * half, dy = sin(angle) * half
            flights.append(Stroke(a: CGPoint(x: c.x - dx, y: c.y - dy), b: CGPoint(x: c.x + dx, y: c.y + dy), heat: 0, glow: w,
                                  alpha: (0.55 + 0.4 * w) * thin * mix(src.alpha, dst.alpha, p), width: (1.1 + 0.5 * w) * thin))
        }
        // Every corner keeps a dot on both sides, so each half shows the whole it belongs to.
        var dots: [Dot] = []
        let opened = still ? 1 : ease((draw.now - move.crossAt) / t.coolMs)
        for (at, wired, of, shown, look) in [(here, held.0, src, move.phase == .landing ? 1 - end : 1, own.src),
                                             (there, held.1, dst, (move.phase == .returning ? 1 - end : 1) * opened, own.dst)] {
            for i in 0..<(solid.nodes ?? at.count) {
                let whole = clamp(0.5 + (at[i].k - 0.85) * 0.8, 0.5, 1) * of.strength
                let alpha = mix(wired.contains(i) ? 0.85 : 0.34, whole, look) * inkAlpha * shown * of.alpha
                if alpha <= 0.01 { continue }
                let node = inkNode * (of.size / 28)
                dots.append(Dot(at: at[i].point, r: mix(1.15 * node + 0.25, 1.2 * node, look), heat: of.work * look, alpha: alpha))
            }
        }
        return (strokes + flights, dots)
    }
}

@testable import InfinitaryKit

/// The computer's project settings and the connection to it, as the drawn Settings presses' bounded check drives them.
/// Presses go one at a time, as `PhoneSettings` sends them; the computer may refuse any; two readings may be under way
/// at once and land in either order. A drop loses the press sent and the readings, and refuses the presses that waited.
/// Android's `PhoneSettingOrders.kt` is the same.
struct PhoneSettingOrders {
    enum Move: String, CaseIterable, Sendable {
        case reviewed, standard, queued
        var field: String { self == .queued ? "delivery" : "rigor" }
        var value: String { switch self { case .reviewed: "reviewed"; case .standard: "standard"; case .queued: "queue-pr" } }
    }
    enum Step: Equatable { case press, take, refuse, answer, ask, serve(Int), land(Int), drop, back }
    enum Heard { case accepted, refused, lost }
    struct Pressed {
        let id: Int
        let move: Move
        var sent = false, made = false
        var heard: Heard?
        /// A kept reading that began after its answer came or was lost.
        var read = false
    }
    private struct Asked { let begun: Int; let after: [Int]; var holds: PhoneJSON? }

    static let first = PhoneJSON.array([.object(["id": .string("buoys"), "rigor": .string("standard"), "delivery": .string("direct-pr")])])

    let script: [Move]
    private(set) var pressed: [Pressed] = []
    private(set) var said = 0
    private var draws = PhoneSettingDraws<String>()
    private var home = first, held = first
    private var asked: [Asked] = [], asks = 0
    private var answer: Bool?
    private var linked = true, dropped = false

    init(_ script: [Move]) { self.script = script }

    private static func value(_ repos: PhoneJSON, _ move: Move) -> String? { repos.list[0][move.field].text }
    private static func draw(_ move: Move) -> (PhoneJSON) -> PhoneJSON {
        PhoneSettingPresses.project("buoys", .object([move.field: .string(move.value)]))
    }
    private var shown: PhoneJSON { draws.over(held, "repos") }
    /// The press sent and not answered.
    private var going: Int? { pressed.firstIndex { $0.sent && $0.heard == nil } }
    /// Each answer asks for a reading, and the screen's own arrival asks once more.
    private var mayAsk: Bool { asks <= pressed.filter { $0.heard != nil }.count && asked.count < 2 }

    func steps() -> [Step] {
        guard linked else { return [.back] }
        var steps: [Step] = []
        // A choice that already reads this way is not offered.
        if pressed.count < script.count, Self.value(shown, script[pressed.count]) != script[pressed.count].value { steps.append(.press) }
        if going != nil { steps += answer == nil ? [.take, .refuse] : [.answer] }
        if mayAsk { steps.append(.ask) }
        for at in asked.indices { steps.append(asked[at].holds == nil ? .serve(at) : .land(at)) }
        if !dropped, going != nil { steps.append(.drop) }
        return steps
    }

    /// Takes one step, and answers what broke a rule on the way.
    mutating func take(_ next: Step) -> String? {
        switch next {
        case .press:
            let move = script[pressed.count]
            pressed.append(Pressed(id: draws.press("repos", Self.draw(move)), move: move))
            if Self.value(shown, move) != move.value { return "\(move) was not drawn at the tap" }
        case .take:
            home = Self.draw(pressed[going!].move)(home); pressed[going!].made = true; answer = true
        case .refuse: answer = false
        case .answer:
            let at = going!
            pressed[at].heard = answer! ? .accepted : .refused
            if answer! { draws.answered(pressed[at].id) } else { draws.refused(pressed[at].id) }
            answer = nil
        case .ask:
            asks += 1
            asked.append(Asked(begun: draws.tick(), after: pressed.indices.filter { pressed[$0].heard != nil }))
        case .serve(let at): asked[at].holds = home
        case .land(let at):
            let one = asked.remove(at: at), taken = draws.read("repos", begun: one.begun, one.holds!)
            if taken.unmade { said += 1 }
            if taken.keep { held = one.holds!; for press in one.after { pressed[press].read = true } }
        case .drop:
            linked = false; dropped = true; asked = []; answer = nil
            for at in pressed.indices where pressed[at].heard == nil {
                pressed[at].heard = pressed[at].sent ? .lost : .refused
                if pressed[at].sent { draws.lost(pressed[at].id) } else { draws.refused(pressed[at].id) }
            }
        case .back: linked = true
        }
        // The next press goes once the one before it is answered.
        if linked, going == nil, let waiting = pressed.firstIndex(where: { $0.heard == nil }) { pressed[waiting].sent = true }
        return broken()
    }

    /// The last press on each field that was not refused is what the screen shows, until a reading asked for after its
    /// answer is kept; a field whose every press was refused shows what the computer last said.
    private func broken() -> String? {
        for field in ["rigor", "delivery"] {
            let here = pressed.filter { $0.move.field == field }
            guard let last = here.last(where: { $0.heard != .refused }) else {
                if let any = here.last, Self.value(shown, any.move) != Self.value(held, any.move) { return "\(any.move) stays drawn, refused" }
                continue
            }
            if last.heard == .lost ? !last.read : true, Self.value(shown, last.move) != last.move.value { return "\(last.move) was taken back early" }
        }
        return nil
    }

    /// The rules once everything has landed.
    func brokenAtRest() -> String? {
        if pressed.contains(where: { $0.heard != .refused && !$0.read }) { return nil }
        if shown != home { return "the screen shows \(shown), and the computer holds \(home)" }
        // A later press that was sent on the same field took its place on the screen, and answers for it.
        let never = pressed.enumerated().filter { at, press in
            press.heard == .lost && !press.made && Self.value(home, press.move) != press.move.value
                && !pressed[(at + 1)...].contains { $0.move.field == press.move.field && $0.sent }
        }.count
        let may = pressed.filter { $0.heard == .lost && !$0.made }.count
        return said < never || said > may ? "\(never) lost presses were never made, and \(said) were told" : nil
    }

    struct Found { var orders = 0; var ends: Set<String> = []; var broken: String? }

    static func everyOrder(_ script: [Move]) -> Found {
        var found = Found()
        func explore(_ world: PhoneSettingOrders, _ path: [Step]) {
            guard found.broken == nil else { return }
            let steps = world.steps()
            if steps.isEmpty {
                found.orders += 1
                for press in world.pressed { found.ends.insert("\(press.heard!)\(press.made ? ", made" : "")\(press.read ? ", read" : "")") }
                if let what = world.brokenAtRest() { found.broken = "\(what)\n\(path)" }
            }
            for step in steps {
                var next = world
                if let what = next.take(step) { found.broken = "\(what)\n\(path + [step])"; return }
                explore(next, path + [step])
            }
        }
        explore(PhoneSettingOrders(script), [])
        return found
    }
}

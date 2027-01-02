@testable import InfinitaryKit
import Foundation

/// The computer and the connection to it, as the ledger's bounded check drives them. It takes presses in the order they
/// were sent and may refuse any; its pushes land in the order it sent them, and the newer of two that wait may land alone;
/// a task's record is read on its own, so it may land before the row's; an answer lands before or after any push. A drop loses the answers under way and the presses not taken. The welcome
/// after it replays the pushes that waited, and the phone then reads the target again. Android's `PhonePressOrders.kt` is
/// the same.
struct PhonePressOrders {
    enum Move: String, CaseIterable, Sendable { case reply, steer, send, queue, unqueue, pin, unpin }
    enum Step: Equatable { case press, take, refuse, land, landRecord, landNewest, answer(Int), drop, back, wait(Int) }
    enum Heard { case accepted, refused, lost }
    struct Pressed { let id: Int; let move: Move; var made = false; var heard: Heard?; var end: PhoneIntentEnd? }

    /// What the computer holds: the captain's lines, by press, and one task.
    struct Holding { var lines: [Int] = []; var policy = "on-request"; var pinned = false }
    /// A task shows on its row and on its open record, which come apart.
    private struct Push { let holding: Holding; let record: Bool; var replayed = false }

    let script: [Move]
    var ledger = PhoneIntentLedger()
    private(set) var pressed: [Pressed] = []
    private var home: Holding
    private var row: Holding
    private var record: Holding
    private var pushes: [Push] = []
    private var going: [Int] = []
    private var answers: [(id: Int, yes: Bool)] = []
    private var linked = true, dropped = false, welcome = 1

    init(_ script: [Move]) {
        self.script = script
        home = Holding(); home.pinned = script.first == .unpin
        if script.first == .unqueue { home.policy = "when-ready" }
        row = home; record = home
        ledger.recordOpened("t")
        if isTask {
            step(.heard(.board(Self.board(row)), welcome: welcome))
            step(.heard(.task(Self.task(record)), welcome: welcome))
        }
    }

    private static func isLine(_ move: Move) -> Bool { [.reply, .steer, .send].contains(move) }
    private static func isPin(_ move: Move) -> Bool { move == .pin || move == .unpin }
    /// Two presses that stand over each other.
    static func shares(_ one: Move, _ other: Move) -> Bool { one == other || (!isLine(one) && !isLine(other) && isPin(one) == isPin(other)) }

    // MARK: - What the computer writes

    static func words(_ press: Int) -> String { "Count the buoys again (\(press))" }

    private static func thread(_ holding: Holding) -> PhoneJSON {
        .object(["cardId": .string("c"), "messages": .array(holding.lines.map {
            .object(["who": .string("captain"), "text": .string(words($0)), "at": .number(1)])
        })])
    }

    private static func crew(_ holding: Holding) -> PhoneCrew {
        PhoneCrew(taskId: "t", earlier: 0, lines: holding.lines.map {
            PhoneCrew.Line(id: "line-\($0)", kind: "sent", text: words($0), title: nil, summary: nil, from: "captain", name: nil,
                           target: nil, reading: nil, result: nil)
        }, revision: "1")
    }

    private static func turn(_ holding: Holding) -> PhoneLastTurn? {
        let rounds = [0] + holding.lines
        func json(_ at: Int) -> [String: Any] {
            var round: [String: Any] = ["you": words(rounds[at]), "askId": "ask-\(rounds[at])"]
            if at > 0, at == rounds.count - 1 { round["previous"] = json(at - 1) }
            return round
        }
        return try! JSONDecoder().decode(PhoneLastTurn.self, from: JSONSerialization.data(withJSONObject: json(rounds.count - 1)))
    }

    private static func board(_ holding: Holding) -> PhoneBoard {
        var task: [String: Any] = ["id": "t", "projectId": "p-harbor", "key": "HAR-1", "kind": "work", "status": "open",
                                   "title": "Chart the northern entrance", "blockedBy": [String](),
                                   "createdAt": 1_791_200_000_000, "startPolicy": holding.policy]
        if holding.pinned { task["pinnedAt"] = 1 }
        return try! JSONDecoder().decode(PhoneBoard.self, from: JSONSerialization.data(withJSONObject: ["seq": 1, "tasks": [task], "projects": [Any]()]))
    }
    private static func task(_ holding: Holding) -> PhoneTask { board(holding).tasks[0] }

    private func snapshot(_ push: Push) -> PhoneSnapshot {
        switch script[0] {
        case .reply: .thread(card: "c", Self.thread(push.holding))
        case .steer: .crew(Self.crew(push.holding))
        case .send: .turn(Self.turn(push.holding))
        default: push.record ? .task(Self.task(push.holding)) : .board(Self.board(push.holding))
        }
    }

    private var isTask: Bool { !Self.isLine(script[0]) }

    private mutating func tell() {
        pushes.append(Push(holding: home, record: false))
        if isTask { pushes.append(Push(holding: home, record: true)) }
    }

    /// The oldest reading of the record that waits.
    private var nextRecord: Int? { pushes.firstIndex(where: \.record) }

    // MARK: - The phone

    /// The lines the phone draws, the computer's and its own, by their words.
    func shownLines() -> [String] {
        switch script[0] {
        case .reply:
            PhoneIntentFold.threads(["c": Self.thread(row)], ledger.drawn)["c"]!["messages"].list.compactMap { $0["text"].text }
        case .steer: PhoneIntentFold.crew(Self.crew(row), ledger.drawn).lines.compactMap(\.text)
        case .send:
            // The strip holds the newest message and the one before it.
            [PhoneIntentFold.lastTurn(Self.turn(row), ledger.drawn)].compactMap { $0 }.flatMap { [$0.previous?.you, $0.you].compactMap { $0 } }
        default: []
        }
    }

    /// Whether the row and the record both show what a task press did.
    func shows(_ move: Move) -> Bool {
        [row, record].allSatisfy { held in
            let task = PhoneIntentFold.task(Self.task(held), ledger.drawn)
            return switch move {
            case .queue: task.startPolicy == "when-ready"
            case .unqueue: task.startPolicy == "on-request"
            case .pin: task.pinnedAt != nil
            case .unpin: task.pinnedAt == nil
            default: true
            }
        }
    }

    private func kind(_ move: Move, _ press: Int) -> PhoneIntent.Kind {
        switch move {
        case .reply:
            .reply(card: "c", text: Self.words(press),
                   before: PhoneIntentLedger.captainMessages(PhoneIntentFold.threads(["c": Self.thread(row)], ledger.drawn)["c"]))
        case .steer:
            .steer(task: "t", text: Self.words(press), before: PhoneIntentLedger.captainSteers(PhoneIntentFold.crew(Self.crew(row), ledger.drawn)))
        case .send: .send(text: Self.words(press), before: PhoneTurnMark(Self.turn(row)))
        case .queue: .queue(task: "t")
        case .unqueue: .unqueue(task: "t")
        case .pin: .pin(task: "t", on: true)
        case .unpin: .pin(task: "t", on: false)
        }
    }

    // MARK: - Steps

    /// What can come next. The accepted wait passes only once everything has landed, as its 15 seconds outlast a push.
    func steps() -> [Step] {
        guard linked else { return [.back] }
        var steps: [Step] = []
        // The screen offers no press its task already reads as.
        if pressed.count < script.count, Self.isLine(script[pressed.count]) || !shows(script[pressed.count]) { steps.append(.press) }
        if !going.isEmpty { steps += [.take, .refuse] }
        if !pushes.isEmpty { steps.append(.land) }
        if let next = nextRecord, next > 0 { steps.append(.landRecord) }
        if !pushes.contains(where: \.replayed), [true, false].contains(where: { one in pushes.filter { $0.record == one }.count > 1 }) {
            steps.append(.landNewest)
        }
        steps += answers.map { .answer($0.id) }
        if !dropped, !going.isEmpty || !answers.isEmpty { steps.append(.drop) }
        if steps.isEmpty, let waiting = ledger.intents.first(where: { $0.state == .accepted && !$0.due }) { steps.append(.wait(waiting.id)) }
        return steps
    }

    private mutating func step(_ event: PhoneIntentLedger.Event) {
        for ended in ledger.step(event) {
            if let at = pressed.firstIndex(where: { $0.id == ended.intent.id }) { pressed[at].end = ended.end }
        }
    }

    private mutating func hear(_ id: Int, _ heard: Heard) {
        pressed[pressed.firstIndex { $0.id == id }!].heard = heard
        switch heard {
        case .accepted: step(.accepted(id, welcome: welcome))
        case .refused: step(.refused(id))
        case .lost: step(.lost(id, welcome: welcome))
        }
    }

    private mutating func land(_ push: Push) {
        if push.record { record = push.holding } else { row = push.holding }
        step(.heard(snapshot(push), welcome: push.replayed ? .min : welcome))
    }

    /// Takes one step, and answers what broke a rule on the way.
    mutating func take(_ next: Step) -> String? {
        switch next {
        case .press:
            let move = script[pressed.count], press = pressed.count + 1
            let id = ledger.add(kind(move, press))
            pressed.append(Pressed(id: id, move: move)); going.append(id)
            if Self.isLine(move) ? !shownLines().contains(Self.words(press)) : !shows(move) { return "\(move) \(press) was not drawn at the tap" }
        case .take:
            let id = going.removeFirst(), at = pressed.firstIndex { $0.id == id }!
            pressed[at].made = true
            switch pressed[at].move {
            case .queue: home.policy = "when-ready"
            case .unqueue: home.policy = "on-request"
            case .pin: home.pinned = true
            case .unpin: home.pinned = false
            default: home.lines.append(at + 1)
            }
            answers.append((id, true)); tell()
        case .refuse: answers.append((going.removeFirst(), false))
        case .land: land(pushes.removeFirst())
        case .landRecord: land(pushes.remove(at: nextRecord!))
        case .landNewest:
            let last = [pushes.last { !$0.record }, pushes.last { $0.record }].compactMap { $0 }
            pushes = []
            for push in last { land(push) }
        case .answer(let id):
            let answer = answers.remove(at: answers.firstIndex { $0.id == id }!)
            hear(id, answer.yes ? .accepted : .refused)
        case .drop:
            linked = false; dropped = true
            let lost = answers.map(\.id) + going
            answers = []; going = []
            for id in lost { hear(id, .lost) }
        case .back:
            linked = true; welcome += 1
            for at in pushes.indices { pushes[at].replayed = true }
            tell()
        case .wait(let id): step(.waited(id))
        }
        return broken()
    }

    /// The rules that hold after every step.
    private func broken() -> String? {
        for (at, press) in pressed.enumerated() {
            if press.made, press.end == .refused || press.end == .unconfirmed, !unknowable { return "\(press.move) \(at + 1) was made, and ended \(press.end!)" }
            // A task that reads as a refused press asked holds it, so there is nothing to take back.
            if press.heard == .refused, press.end != .refused, Self.isLine(press.move) || press.end != .held { return "\(press.move) \(at + 1) was refused, and ended \(press.end.map(\.rawValue) ?? "never")" }
            if press.heard != .refused, press.end == nil || press.end == .held, !Self.isLine(press.move),
               !pressed[(at + 1)...].contains(where: { Self.shares($0.move, press.move) }), !shows(press.move) {
                return "\(press.move) \(at + 1) was taken back early"
            }
        }
        return nil
    }

    /// Whether the computer's own task reads as the press asked.
    private func stands(_ move: Move) -> Bool {
        switch move {
        case .queue: home.policy == "when-ready"
        case .unqueue: home.policy == "on-request"
        case .pin: home.pinned
        case .unpin: !home.pinned
        default: false
        }
    }

    /// Two lost lines at once: the computer shows how many came, never whose.
    private var unknowable: Bool { Self.isLine(script[0]) && pressed.filter { $0.heard == .lost }.count > 1 }

    /// The rules once everything has landed.
    func brokenAtRest() -> String? {
        if !ledger.isEmpty { return "never ended: \(ledger.intents.map(\.kind))" }
        for (at, press) in pressed.enumerated() where press.heard == .lost && !press.made {
            // Its place reads as it asked without it, or a later press moved it on.
            let over = stands(press.move) || !Self.isLine(press.move) && pressed[(at + 1)...].contains { Self.shares($0.move, press.move) }
            if press.end != .unconfirmed, !unknowable, !over { return "\(press.move) \(at + 1) was never made, and ended \(press.end.map(\.rawValue) ?? "never")" }
        }
        if unknowable {
            let gone = pressed.filter { $0.end == .unconfirmed }.count, never = pressed.filter { $0.heard == .lost && !$0.made }.count
            if gone != never { return "\(never) lost lines were never made, and \(gone) were taken back" }
        }
        return nil
    }

    // MARK: - Every order

    struct Found { var orders = 0; var ends: Set<String> = []; var broken: String? }

    static func everyOrder(_ script: [Move]) -> Found {
        var found = Found()
        func explore(_ world: PhonePressOrders, _ path: [Step]) {
            guard found.broken == nil else { return }
            let steps = world.steps()
            if steps.isEmpty {
                found.orders += 1
                for press in world.pressed { found.ends.insert("\(press.heard!) \(press.end?.rawValue ?? "never")") }
                if let what = world.brokenAtRest() { found.broken = "\(what)\n\(path)" }
            }
            for step in steps {
                var next = world
                if let what = next.take(step) { found.broken = "\(what)\n\(path + [step])"; return }
                explore(next, path + [step])
            }
        }
        explore(PhonePressOrders(script), [])
        return found
    }
}

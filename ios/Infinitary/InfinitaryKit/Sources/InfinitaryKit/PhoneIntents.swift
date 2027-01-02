import Foundation

/// INF-2553, the captain's direction B: every change the captain makes on this phone is an intent, drawn at once over
/// the home's last snapshot and kept until the home's own evidence settles it. The snapshot is never edited, so taking
/// a prediction back is dropping its intent. The table of kinds, what each predicts and what settles it is
/// `src/shared/intents.ts`; `Fixtures/PhoneIntents.json` is the fixture both sides replay.
public struct PhoneIntent: Sendable, Equatable, Identifiable {
    public enum Kind: Sendable, Equatable {
        /// Close a card: it leaves the stage.
        case close(card: String, lifecycle: String?, offer: String?)
        /// A footer or body choice: the card leaves the stage.
        case choose(card: String, lifecycle: String?, offer: String?)
        /// Put a card aside: it leaves the stage for its task row.
        case putAside(card: String, lifecycle: String?, offer: String?)
        case bringBack(card: String)
        /// INF-4541: the captain saw this update of the card, so N new and the arrows' dots skip it before the home's
        /// own seen mark comes back.
        case seen(card: String, lifecycle: String?, update: String)
        /// A reply under a card: its words join the thread, marked sending. `before` counts the captain's messages the
        /// thread showed at the tap, sending ones included: the home writes a reply's words its own way (trimmed, with a
        /// line for each picture), so the evidence counts messages and never compares words.
        case reply(card: String, text: String, before: Int)
        /// A message to the first mate: it shows as the last turn, marked sending. `before` is the last turn shown at the
        /// tap, which the home's turn for this message follows; the words are never compared.
        case send(text: String, before: PhoneTurnMark?)
        /// Start or Continue a task: the record and its row read Starting.
        case start(task: String, move: String)
        /// Explicit Done or Dismiss: the record and row show the selected ending. `note` is the answer it reads away
        /// where the task may stay open behind it, for another card that still asks: then only the answer goes.
        case finish(task: String, ending: PhoneTaskEnding, note: String? = nil)
        /// Drop task or Stop: the task closes as dropped.
        case drop(task: String)
        /// Queue it: the task starts by itself once nothing holds it.
        case queue(task: String)
        /// Back to backlog: the task waits for the captain's Start.
        case unqueue(task: String)
        /// Pin or Unpin: the task's place at the top of Tasks.
        case pin(task: String, on: Bool)
        /// Interrupt a crewmate's turn: the record reads Stopping.
        case interrupt(task: String)
        /// Steer a crewmate: the words show as sent in its transcript. `before` counts the captain's steers the
        /// transcript showed at the tap, sending ones included, as a reply's does.
        case steer(task: String, text: String, before: Int)
        /// Take back the newest message (INF-6763's plan): the strip reads it Reverted, its words struck.
        case takeBack(ask: String)

        /// The card a press answers and the opening it was made on: a choice, or a note's own button.
        var press: (card: String, lifecycle: String?)? {
            switch self {
            case let .choose(card, lifecycle, _), let .close(card, lifecycle, _): return (card, lifecycle)
            default: return nil
            }
        }
    }

    /// `sent` waits on the home's result; `accepted` on the snapshot that holds the change; `unknown` lost its result
    /// and waits for the first snapshot read after the phone reaches its computer again.
    public enum State: Sendable, Equatable { case sent, accepted, unknown(welcome: Int) }

    public let id: Int
    public internal(set) var kind: Kind
    public internal(set) var state: State
    public let at: Date
    /// The connection its acceptance came on.
    var acceptedAt: Int?
    /// Accepted, and `acceptedWait` passed with nothing showing it: it goes once the earlier ones on its target have.
    var due = false
    /// The home showed one more line on its target while a later press waits there: it is drawn no more, and stays until
    /// its answer says whether that line was its own or the later one's.
    public internal(set) var counted = false

    init(id: Int, kind: Kind, at: Date) { self.id = id; self.kind = kind; state = .sent; self.at = at }
}

/// The two explicit task endings offered by the home; never inferred from a card leaving.
/// Both close as answered: Done receipts an answer, and the question's Decline (still sent as
/// `dismiss-question`) is the captain's answer no to every choice (INF-3108).
public enum PhoneTaskEnding: String, Sendable, CaseIterable {
    case answerDone = "answer-done"
    case dismissQuestion = "dismiss-question"
    public var status: String { "done" }
    public var reason: String { "answered" }
}

/// Which last turn a message was sent after, which the home's next turn follows. An older home names no message, so its
/// words and the ones before them stand in.
public struct PhoneTurnMark: Sendable, Equatable {
    public let you: String
    public let ask: String?
    public let previous: String?
    public init(you: String, ask: String? = nil, previous: String?) { self.you = you; self.ask = ask; self.previous = previous }
    public init?(_ turn: PhoneLastTurn?) {
        guard let turn else { return nil }
        self.init(you: turn.you, ask: turn.askId, previous: turn.previous?.you)
    }

    /// The message that followed `before`, as its own mark, or nil while none has (`turnAfter`, src/shared/turnIntents.ts).
    static func after(_ before: PhoneTurnMark?, _ turn: PhoneLastTurn?) -> PhoneTurnMark? {
        guard let turn, let now = PhoneTurnMark(turn) else { return nil }
        if let ask = now.ask, before == nil || before?.ask != nil {
            if before?.ask == ask { return nil }
            // Two or more messages later, the older of the two drawn is the first known to follow it.
            if let older = turn.previous, let olderAsk = older.askId, olderAsk != before?.ask {
                return PhoneTurnMark(you: older.you, ask: olderAsk, previous: before?.you)
            }
            return now
        }
        let moved = now.you != before?.you || now.previous != before?.previous
        return moved && turn.previous?.you == before?.you ? now : nil
    }
}

public enum PhoneIntentEvidence: Sendable, Equatable {
    /// The snapshot already holds the change: the intent retires and nothing on screen moves.
    case holds
    /// The thing the intent named changed under it (a revised card, a closed task): the intent goes, with no notice.
    case void
    /// The snapshot is about the intent's target and does not hold the change.
    case lacks
}

/// A snapshot the home sent, as the ledger reads it.
public enum PhoneSnapshot: Sendable {
    case cards([PhoneCard])
    case thread(card: String, PhoneJSON)
    case board(PhoneBoard)
    case task(PhoneTask)
    case turn(PhoneLastTurn?)
    case crew(PhoneCrew)
}

/// How a pending change ended (`PressEnd`, src/renderer/src/app/pressSteps.ts).
public enum PhoneIntentEnd: String, Sendable {
    /// The home shows it.
    case held
    /// What it stood on changed or went, so there is nothing left to say.
    case void
    /// Accepted, and nothing came to show it.
    case waited
    /// The home refused it.
    case refused
    /// Its answer was lost, and a reading since does not show it.
    case unconfirmed
}

/// The captain's pending intents and the rules that settle them; pure, so the session only wires it. It takes the
/// window's own step (`stepPresses` in src/renderer/src/app/pressSteps.ts): presses on one target settle in the order
/// made, over the newest snapshot of each part the home sent.
public struct PhoneIntentLedger: Sendable {
    public enum Event: Sendable {
        case accepted(Int, welcome: Int)
        case refused(Int)
        /// The result was lost (a cut connection, the serve watchdog, a reload).
        case lost(Int, welcome: Int)
        /// An accepted change waited as long as it may.
        case waited(Int)
        /// `welcome` counts the connections that were welcomed, so a lost change is settled only by a snapshot read
        /// after the phone reached its computer again; a push the welcome replays can predate it and passes `Int.min`.
        case heard(PhoneSnapshot, welcome: Int)
        case recordClosed(String)
    }
    public struct Ended: Sendable, Equatable {
        public let intent: PhoneIntent
        public let end: PhoneIntentEnd
    }
    private enum Part: Hashable { case cards, thread(String), board, record(String), turn, crew(String) }

    public private(set) var intents: [PhoneIntent] = []
    private var lastID = 0
    /// The newest snapshot of each part while something is pending, and of the board and each open record: one press ending
    /// by its answer lets the next on its target be read against the same words of the home's. `after` is the last press
    /// made before it came.
    private var heard: [Part: (snapshot: PhoneSnapshot, welcome: Int, after: Int)] = [:]
    /// The records on screen. The board's push and a record's own reading come apart, so a task change stays drawn until
    /// both show it; the reading of a record that is not on screen speaks once and is not kept.
    private var records: [String: Int] = [:]

    public init() {}

    public var isEmpty: Bool { intents.isEmpty }
    /// The changes the screens draw.
    public var drawn: [PhoneIntent] { intents.filter { !$0.counted } }

    @discardableResult
    public mutating func add(_ kind: PhoneIntent.Kind, at: Date = Date()) -> Int {
        lastID += 1
        intents.append(PhoneIntent(id: lastID, kind: kind, at: at))
        _ = settle()
        return lastID
    }

    public func intent(_ id: Int) -> PhoneIntent? { intents.first { $0.id == id } }

    public mutating func clear() { intents = []; heard = [:] }

    public mutating func recordOpened(_ task: String) { records[task, default: 0] += 1 }

    /// One thing that happened, and the intents it ended.
    public mutating func step(_ event: Event) -> [Ended] {
        var ended: [Ended] = []
        var passing: Part?
        switch event {
        case let .accepted(id, welcome):
            guard let index = index(id), intents[index].state == .sent else { break }
            // The line counted for it was its own, so the later ones stand where they are.
            if intents[index].counted { ended.append(Ended(intent: intents.remove(at: index), end: .held)) }
            else { intents[index].state = .accepted; intents[index].acceptedAt = welcome }
        case let .refused(id):
            guard let index = index(id), intents[index].state == .sent else { break }
            ended.append(Ended(intent: gone(at: index, .refused), end: .refused))
        case let .lost(id, welcome):
            guard let index = index(id), intents[index].state == .sent else { break }
            // The phone sends a sighting again by itself, so one its computer may not have is let go at once.
            if case .seen = intents[index].kind { ended.append(Ended(intent: gone(at: index, .void), end: .void)) }
            else { intents[index].state = .unknown(welcome: welcome) }
        case let .waited(id):
            if let index = index(id), intents[index].state == .accepted { intents[index].due = true }
        case let .heard(snapshot, welcome):
            let part = Self.part(snapshot)
            guard !intents.isEmpty || onScreen(part) else { return [] }
            heard[part] = (snapshot, welcome, lastID)
            if case .record = part, !onScreen(part) { passing = part }
        case let .recordClosed(task):
            records[task] = records[task].flatMap { $0 > 1 ? $0 - 1 : nil }
            if records[task] == nil { heard[.record(task)] = nil }
        }
        ended += settle()
        if let passing { heard[passing] = nil }
        return ended
    }

    private func index(_ id: Int) -> Int? { intents.firstIndex { $0.id == id } }

    /// Reads the first press of each target against what the home last said, until none ends.
    private mutating func settle() -> [Ended] {
        var ended: [Ended] = []
        while settleOne(&ended) {}
        if intents.isEmpty { heard = heard.filter { onScreen($0.key) } }
        return ended
    }

    /// The board and an open record, whose last reading is kept with nothing pending too: a press made on a task later
    /// stays drawn until its row and that record both show it, whichever does first.
    private func onScreen(_ part: Part) -> Bool {
        switch part {
        case .board: true
        case let .record(task): records[task] != nil
        default: false
        }
    }

    /// Whether one press ended, or stopped being drawn.
    private mutating func settleOne(_ ended: inout [Ended]) -> Bool {
        var targets: Set<String> = []
        for index in intents.indices {
            let intent = intents[index]
            if intent.counted {
                guard let end = ownLine(at: index) else { continue }
                ended.append(Ended(intent: end == .held ? intents.remove(at: index) : gone(at: index, end), end: end))
                return true
            }
            guard targets.insert(intent.target).inserted, let end = end(of: intent, at: index) else { continue }
            if end == .held, intent.state != .accepted, intent.isLine, !later(than: index).isEmpty {
                // Only the number of lines is read, so this one may be the later press's.
                var waiting = gone(at: index, .held)
                waiting.counted = true
                intents.insert(waiting, at: index)
            } else {
                ended.append(Ended(intent: gone(at: index, end), end: end))
            }
            return true
        }
        return false
    }

    private func end(of intent: PhoneIntent, at index: Int) -> PhoneIntentEnd? {
        let said = said(of: intent)
        switch Self.together(intent.kind, said.map(\.says)) {
        case .holds: return .held
        case .void: return .void
        case .lacks:
            if intent.due { return .waited }
            guard case .unknown(let lost) = intent.state else { return nil }
            let missing = Set(said.filter { $0.says == .lacks && $0.welcome > lost }.map(\.part))
            if missing.isEmpty { return nil }
            // A reading without it stands as a later press there asked, so what came of this one is past telling.
            return later(than: index).contains { self.said(of: $0).contains { $0.says == .holds && missing.contains($0.part) } } ? .void : .unconfirmed
        }
    }

    /// Whether the line counted for a lost press is its own, or a later one's; nil while neither is told.
    private func ownLine(at index: Int) -> PhoneIntentEnd? {
        guard case .unknown(let lost) = intents[index].state,
              let read = said(of: intents[index]).first(where: { $0.says == .holds && $0.welcome > lost })?.welcome
        else { return nil }
        let later = later(than: index)
        if later.allSatisfy(holds) { return .held }
        // One made before the reading and missing from it is the line the reading counts, so this one is not there.
        if later.contains(where: { $0.state == .accepted && ($0.due || read > ($0.acceptedAt ?? .max)) }) { return .unconfirmed }
        return later.allSatisfy { if case .unknown(let lost) = $0.state { read > lost } else { false } } ? .held : nil
    }

    /// The later presses drawn on the same target.
    private func later(than index: Int) -> [PhoneIntent] {
        intents[(index + 1)...].filter { !$0.counted && $0.target == intents[index].target }
    }

    private func holds(_ intent: PhoneIntent) -> Bool { Self.together(intent.kind, said(of: intent).map(\.says)) == .holds }

    /// A reading from before the press cannot say what came of it: a closed task's row is already gone from the board, and
    /// a row older than two presses can look as the second one asked.
    private func said(of intent: PhoneIntent) -> [(part: Part, says: PhoneIntentEvidence, welcome: Int)] {
        heard.compactMap { part, read in
            Self.evidence(intent.kind, read.snapshot).map { (part, read.after < intent.id ? .lacks : $0, read.welcome) }
        }
    }

    /// What the parts that speak of one change say together. A task shows on its row and its record, each read on its own,
    /// so its change stays drawn until none of them lacks it; a reply's thread and its card speak of the same words.
    private static func together(_ kind: PhoneIntent.Kind, _ said: [PhoneIntentEvidence]) -> PhoneIntentEvidence {
        let order: [PhoneIntentEvidence] = if case .reply = kind { [.holds, .void] } else { [.lacks, .holds, .void] }
        return order.first(where: said.contains) ?? .lacks
    }

    private static func part(_ snapshot: PhoneSnapshot) -> Part {
        switch snapshot {
        case .cards: .cards
        case .thread(let card, _): .thread(card)
        case .board: .board
        case .task(let task): .record(task.id)
        case .turn: .turn
        case .crew(let crew): .crew(crew.taskId)
        }
    }

    /// Removes a press. A reply or steer counted the ones still sending in its place at its tap, so each later one there
    /// stops counting this one, unless the home holds it; a later message follows the turn that arrived, or what this one
    /// would have followed.
    private mutating func gone(at index: Int, _ end: PhoneIntentEnd) -> PhoneIntent {
        let gone = intents.remove(at: index)
        var turn: PhoneLastTurn?
        if case let .turn(held)? = heard[.turn]?.snapshot { turn = held }
        for later in intents.indices[index...] {
            switch (gone.kind, intents[later].kind) {
            case let (.reply(card, _, _), .reply(other, text, before)) where other == card && end != .held:
                intents[later].kind = .reply(card: other, text: text, before: before - 1)
            case let (.steer(task, _, _), .steer(other, text, before)) where other == task && end != .held:
                intents[later].kind = .steer(task: other, text: text, before: before - 1)
            case let (.send(_, mark), .send(text, _)):
                intents[later].kind = .send(text: text, before: (end == .held ? PhoneTurnMark.after(mark, turn) : nil) ?? mark)
            default: break
            }
        }
        return gone
    }

    /// What `snapshot` says of an intent of this kind, or nil when it says nothing about it.
    public static func evidence(_ kind: PhoneIntent.Kind, _ snapshot: PhoneSnapshot) -> PhoneIntentEvidence? {
        switch (kind, snapshot) {
        case let (.close(id, lifecycle, offer), .cards(cards)):
            guard let card = cards.first(where: { $0.id == id }), same(card.lifecycleID, lifecycle) else { return .holds }
            return same(card.offerID, offer) ? .lacks : .void
        case let (.choose(id, lifecycle, offer), .cards(cards)):
            guard let card = cards.first(where: { $0.id == id }), same(card.lifecycleID, lifecycle) else { return .holds }
            if card.awaiting != nil && card.sentBackAt == nil { return .holds }
            return same(card.offerID, offer) ? .lacks : .void
        case let (.putAside(id, lifecycle, offer), .cards(cards)):
            guard let card = cards.first(where: { $0.id == id }), same(card.lifecycleID, lifecycle) else { return .holds }
            if card.minimized { return .holds }
            return same(card.offerID, offer) ? .lacks : .void
        case let (.bringBack(id), .cards(cards)):
            guard let card = cards.first(where: { $0.id == id }) else { return .void }
            return card.minimized ? .lacks : .holds
        case let (.seen(id, lifecycle, update), .cards(cards)):
            guard let card = cards.first(where: { $0.id == id }), same(card.lifecycleID, lifecycle),
                  card.currentUpdateID == update else { return .void }
            return card.currentUpdateSeen ? .holds : .lacks
        case let (.reply(id, _, _), .cards(cards)):
            return cards.contains { $0.id == id } ? nil : .void
        case let (.reply(id, _, before), .thread(card, thread)):
            guard card == id else { return nil }
            return captainMessages(thread) > before ? .holds : .lacks
        case let (.send(_, before), .turn(turn)):
            return PhoneTurnMark.after(before, turn) != nil ? .holds : .lacks
        case let (.start(id, _), .board(board)), let (.finish(id, _, _), .board(board)), let (.interrupt(id), .board(board)),
             let (.drop(id), .board(board)), let (.queue(id), .board(board)), let (.unqueue(id), .board(board)),
             let (.pin(id, _), .board(board)):
            return board.tasks.first { $0.id == id }.map { PhoneTaskPresses.evidence(kind, $0) } ?? .void
        case let (.start(id, _), .task(task)), let (.finish(id, _, _), .task(task)), let (.interrupt(id), .task(task)),
             let (.drop(id), .task(task)), let (.queue(id), .task(task)), let (.unqueue(id), .task(task)),
             let (.pin(id, _), .task(task)):
            return task.id == id ? PhoneTaskPresses.evidence(kind, task) : nil
        case let (.steer(id, _, before), .crew(crew)):
            guard crew.taskId == id else { return nil }
            return captainSteers(crew) > before ? .holds : .lacks
        case let (.takeBack(ask), .turn(turn)):
            // A last turn that no longer holds the message moved past it; a message it holds settles by its mark.
            guard let turn else { return .lacks }
            return turn.takenBack(ask).map { $0 ? .holds : .lacks } ?? .void
        default: return nil
        }
    }

    /// An identity the phone did not hold matches any; one it held must match.
    private static func same(_ now: String?, _ then: String?) -> Bool { then == nil || now == then }

    /// The captain's messages in a thread, those still sending included.
    public static func captainMessages(_ thread: PhoneJSON?) -> Int {
        (thread?["messages"].list ?? []).filter { $0["who"].text == "captain" }.count
    }

    /// The captain's steers in a transcript, those still sending included.
    public static func captainSteers(_ crew: PhoneCrew?) -> Int {
        (crew?.lines ?? []).filter { $0.kind == "sent" && $0.from == "captain" }.count
    }
}

/// The folds: what the screens show, the home's snapshot with the pending intents drawn over it in the order sent.
public enum PhoneIntentFold {
    public static func cards(_ synced: [PhoneCard], _ intents: [PhoneIntent]) -> [PhoneCard] {
        guard !intents.isEmpty else { return synced }
        var cards = synced
        for intent in intents {
            switch intent.kind {
            case let .close(id, _, _), let .choose(id, _, _):
                cards.removeAll { $0.id == id }
            case let .putAside(id, _, _):
                cards = cards.map { $0.id == id ? $0.minimizing(true) : $0 }
            case let .bringBack(id):
                cards = cards.map { $0.id == id ? $0.minimizing(false) : $0 }
            case let .seen(id, _, update):
                cards = cards.map { $0.id == id && $0.currentUpdateID == update ? $0.seeing() : $0 }
            default: break
            }
        }
        return cards
    }

    /// A reply's words join its thread as the captain's, marked `sending`, as the thread push will carry them.
    public static func threads(_ synced: [String: PhoneJSON], _ intents: [PhoneIntent]) -> [String: PhoneJSON] {
        var threads = synced
        for intent in intents {
            guard case let .reply(id, text, _) = intent.kind, !intent.counted else { continue }
            var thread: [String: PhoneJSON] = ["cardId": .string(id), "messages": .array([])]
            if case .object(let held) = threads[id] ?? .null { thread = held }
            let message: PhoneJSON = .object(["who": .string("captain"), "text": .string(text),
                                              "at": .number(intent.at.timeIntervalSince1970 * 1000), "sending": .bool(true)])
            thread["messages"] = .array((thread["messages"] ?? .null).list + [message])
            threads[id] = .object(thread)
        }
        return threads
    }

    /// The message sent is the newest round, with no reply yet; the round it follows becomes the older one. A message
    /// taken back reads taken back wherever it stands.
    public static func lastTurn(_ synced: PhoneLastTurn?, _ intents: [PhoneIntent]) -> PhoneLastTurn? {
        var turn = synced
        for intent in intents where !intent.counted {
            switch intent.kind {
            case let .send(text, _): turn = PhoneLastTurn(you: text, reply: nil, previous: turn?.round)
            case let .takeBack(ask): turn = turn?.marking(ask)
            default: break
            }
        }
        return turn
    }

    public static func board(_ synced: PhoneBoard?, _ intents: [PhoneIntent]) -> PhoneBoard? {
        guard var board = synced, intents.contains(where: { $0.taskID != nil }) else { return synced }
        board.tasks = board.tasks.map { task($0, intents) }
        return board
    }

    public static func task(_ synced: PhoneTask, _ intents: [PhoneIntent]) -> PhoneTask {
        var task = synced
        for intent in intents where intent.taskID == task.id {
            // The part that shows it first draws the home's own; the press is still drawn where the home's reading lacks it.
            guard PhoneTaskPresses.evidence(intent.kind, task) == .lacks else { continue }
            PhoneTaskPresses.draw(intent.kind, at: intent.at.timeIntervalSince1970 * 1000, on: &task)
        }
        return task
    }

    /// A steer's words show as sent in its transcript, under an id the home never writes.
    public static func crew(_ synced: PhoneCrew, _ intents: [PhoneIntent]) -> PhoneCrew {
        let lines = intents.compactMap { intent -> PhoneCrew.Line? in
            guard case let .steer(id, text, _) = intent.kind, id == synced.taskId, !intent.counted else { return nil }
            return PhoneCrew.Line(id: "\(PhoneCrew.Line.sendingPrefix)\(intent.id)", kind: "sent", text: text, title: nil,
                                  summary: nil, from: "captain", name: nil, target: nil, reading: nil, result: nil)
        }
        guard !lines.isEmpty else { return synced }
        return PhoneCrew(taskId: synced.taskId, earlier: synced.earlier, lines: synced.lines + lines, revision: synced.revision)
    }
}

extension PhoneIntent {
    /// The task an intent changes, for the board's fold.
    public var taskID: String? {
        switch kind {
        case let .start(id, _), let .finish(id, _, _), let .interrupt(id), let .steer(id, _, _), let .drop(id), let .queue(id),
             let .unqueue(id), let .pin(id, _): return id
        default: return nil
        }
    }

    /// Presses on one target settle in the order made; the parts of one card, or of one task, are apart (`targetOf`,
    /// src/renderer/src/app/pressLedger.ts).
    var target: String {
        switch kind {
        case let .close(id, _, _), let .choose(id, _, _), let .putAside(id, _, _), let .bringBack(id): "place:\(id)"
        case let .seen(id, _, _): "seen:\(id)"
        case let .reply(id, _, _): "thread:\(id)"
        case .send: "send"
        case let .takeBack(ask): "takeBack:\(ask)"
        case let .steer(id, _, _): "steer:\(id)"
        case let .pin(id, _): "pin:\(id)"
        case let .interrupt(id): "interrupt:\(id)"
        case let .start(id, _), let .finish(id, _, _), let .drop(id), let .queue(id), let .unqueue(id): "task:\(id)"
        }
    }

    /// It joins a list whose lines are only counted, so one more of them may be a later press's.
    var isLine: Bool {
        switch kind {
        case .reply, .send, .steer: true
        default: false
        }
    }

    /// Where an iPhone on its side says why the intent was taken back: its card's own line, or the composer's for a
    /// message.
    public var place: String? {
        switch kind {
        case .send, .takeBack: return Self.messagePlace
        default: return cardID
        }
    }
    public static let messagePlace = "message"

    public var cardID: String? {
        switch kind {
        case let .close(id, _, _), let .choose(id, _, _), let .putAside(id, _, _), let .bringBack(id), let .reply(id, _, _): return id
        default: return nil
        }
    }
}

extension PhoneCard {
    /// The same card, put aside or brought back, as the home writes `minimized`.
    func minimizing(_ minimized: Bool) -> PhoneCard {
        guard case .object(var value) = value else { return self }
        if minimized { value["minimized"] = .bool(true) } else { value.removeValue(forKey: "minimized") }
        return PhoneCard(trusted: .object(value), worded: worded)
    }
}

extension PhoneCard {
    /// The same card with its current update read, as the home writes `currentUpdateSeen`.
    func seeing() -> PhoneCard {
        guard case .object(var value) = value else { return self }
        value["currentUpdateSeen"] = .bool(true)
        return PhoneCard(trusted: .object(value), worded: worded)
    }
}

extension PhoneCrew.Line {
    /// The id prefix of a steer the home has not shown yet.
    public static let sendingPrefix = "sending-"
    public var sending: Bool { id.hasPrefix(Self.sendingPrefix) }
}

/// Why a change shown at the tap was taken back, said once where the captain is.
public struct PhoneChangeNotice: Equatable, Sendable, Identifiable {
    public let id = UUID()
    public let words: String
    /// The place whose own line keeps the words on an iPhone on its side (`PhoneIntent.place`).
    public let place: String?
    public init(words: String, place: String? = nil) { self.words = words; self.place = place }
}

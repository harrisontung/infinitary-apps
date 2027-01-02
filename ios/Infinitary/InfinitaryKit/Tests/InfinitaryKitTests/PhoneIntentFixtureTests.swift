import Foundation
import Testing
@testable import InfinitaryKit

/// `Fixtures/PhoneIntents.json`, the table every app replays, as this kit reads it.
enum PhoneIntentFixture {
    static let json: PhoneJSON = {
        let url = Bundle.module.url(forResource: "PhoneIntents", withExtension: "json", subdirectory: "Fixtures")!
        return try! JSONDecoder().decode(PhoneJSON.self, from: Data(contentsOf: url))
    }()

    static func named(_ group: String) -> Set<String> {
        guard case .object(let entries) = json["windowOnly"][group] else { return [] }
        return Set(entries.keys)
    }

    /// The phones make this press; the table names each kind they do not.
    static func isPhones(_ intent: PhoneJSON) -> Bool { !named("kinds").contains(intent["kind"].text!) }

    /// A message that replaces another is two presses here, the take back made first (`replace`).
    static func kinds(_ json: PhoneJSON) -> [PhoneIntent.Kind] {
        let card = json["card"].text ?? "", lifecycle = json["lifecycle"].text, offer = json["offer"].text
        let task = json["task"].text ?? "", before = json["before"]
        switch json["kind"].text {
        case "close": return [.close(card: card, lifecycle: lifecycle, offer: offer)]
        case "choose": return [.choose(card: card, lifecycle: lifecycle, offer: offer)]
        case "putAside": return [.putAside(card: card, lifecycle: lifecycle, offer: offer)]
        case "bringBack": return [.bringBack(card: card)]
        case "seen": return [.seen(card: card, lifecycle: lifecycle, update: json["update"].text!)]
        case "reply": return [.reply(card: card, text: json["text"].text!, before: Int(before.numeric!))]
        case "send":
            let mark = before["you"].text.map { PhoneTurnMark(you: $0, ask: before["ask"].text, previous: before["previous"].text) }
            let send = PhoneIntent.Kind.send(text: json["round"]["you"].text!, before: mark)
            return (json["replaces"].text.map { [.takeBack(ask: $0)] } ?? []) + [send]
        case "takeBack": return [.takeBack(ask: json["ask"].text!)]
        case "start": return [.start(task: task, move: json["move"].text!)]
        case "finish": return [.finish(task: task, ending: PhoneTaskEnding(rawValue: json["ending"].text!)!, note: json["note"].text)]
        case "drop": return [.drop(task: task)]
        case "queue": return [.queue(task: task)]
        case "unqueue": return [.unqueue(task: task)]
        case "pin": return [.pin(task: task, on: json["on"] == .bool(true))]
        case "interrupt": return [.interrupt(task: task)]
        case "steer": return [.steer(task: task, text: json["line"]["text"].text!, before: Int(before.numeric!))]
        default: preconditionFailure("The table names a kind this phone neither draws nor leaves to the window: \(json["kind"])")
        }
    }

    static func ledger(_ intents: [PhoneJSON], at: Date = Date()) -> PhoneIntentLedger {
        var ledger = PhoneIntentLedger()
        for kind in intents.flatMap(kinds) { ledger.add(kind, at: at) }
        return ledger
    }

    static func read<T: Decodable>(_ json: PhoneJSON, as type: T.Type = T.self) throws -> T {
        try JSONDecoder().decode(type, from: JSONEncoder().encode(json))
    }

    /// `json` with each field of `fields` in place of its own.
    static func with(_ json: PhoneJSON, _ fields: PhoneJSON) -> PhoneJSON {
        guard case .object(var value) = json, case .object(let fields) = fields else { return json }
        for (key, field) in fields { value[key] = field }
        return .object(value)
    }

    /// The home's entry `entry` names, with its own fields over it.
    static func of(_ home: PhoneJSON, _ entry: PhoneJSON) -> PhoneJSON {
        with(home.list.first { $0["id"].text == entry["of"].text }!, entry["with"])
    }
}

/// "when i use my macbook to control my first mate on mac mini and i'm on a slow network, almost every action i take has
/// a delay", and the approved plan's one fixture: the window and both phones replay every kind's fold and evidence and
/// what becomes of presses, so the three cannot drift. The cards' half is `PhoneIntentsTests`.
struct PhoneIntentFixtureTests {
    private typealias Table = PhoneIntentFixture
    private let table = Table.json

    @Test func drawsTheLastTurnAsTheWindowDoes() throws {
        let turns = table["turns"]
        for fold in turns["folds"].list where fold["intents"].list.allSatisfy(Table.isPhones) {
            let home: PhoneLastTurn = try Table.read(Table.with(turns["home"], fold["with"]))
            let intents = Table.ledger(fold["intents"].list).intents
            let sending = intents.filter { if case .send = $0.kind { true } else { false } }.count
            let turn = try #require(PhoneIntentFold.lastTurn(home, intents))
            var rounds = [(turn.you, turn.takenBack)]
            if let previous = turn.previous { rounds.append((previous.you, previous.takenBack)) }
            let shown = rounds.enumerated().map { place, round in
                [round.0, place < sending ? "sending" : round.1 == true ? "reverted" : "said"]
            }
            #expect(shown == fold["shows"].list.map { $0.list.compactMap(\.text) }, "\(fold["name"])")
        }
    }

    @Test func readsATurnAsTheWindowDoes() throws {
        for entry in table["turns"]["evidence"].list where Table.isPhones(entry["intent"]) {
            let turn: PhoneLastTurn = try Table.read(entry["turn"])
            let says = PhoneIntentLedger.evidence(Table.kinds(entry["intent"])[0], .turn(turn))
            #expect(says.map { "\($0)" } == entry["says"].text, "\(entry["name"])")
        }
    }

    @Test func drawsATaskAsTheWindowDoes() throws {
        let tasks = table["tasks"], at = Date(timeIntervalSince1970: tasks["at"].numeric! / 1000)
        for fold in tasks["folds"].list where fold["intents"].list.allSatisfy(Table.isPhones) {
            let home = Table.with(tasks["home"].list.first { $0["id"] == fold["task"] }!, .object(["moves": fold["moves"]]))
            let shown = PhoneIntentFold.task(try Table.read(home), Table.ledger(fold["intents"].list, at: at).intents)
            guard case .object(var shows) = fold["shows"] else { Issue.record("\(fold["name"]) shows nothing"); continue }
            if shows.removeValue(forKey: "stopping") == .bool(true) { shows["activity"] = .string("stopping") }
            let expected: PhoneTask = try Table.read(Table.with(home, .object(shows)))
            for field in shows.keys where !Table.named("fields").contains(field) {
                #expect(try value(field, of: shown) == value(field, of: expected), "\(fold["name"]): \(field)")
            }
            if case .object(let offers) = fold["offers"] {
                for (move, ok) in offers { #expect(shown.moves?[move]?.ok == (ok == .bool(true)), "\(fold["name"]): \(move)") }
            }
        }
    }

    private func value(_ field: String, of task: PhoneTask) throws -> String {
        let held = try #require(Mirror(reflecting: task).children.first { $0.label == field }, "This phone's task holds no \(field)")
        return String(reflecting: held.value)
    }

    @Test func readsATaskAsTheWindowDoes() throws {
        let tasks = table["tasks"]
        for entry in tasks["evidence"].list where Table.isPhones(entry["intent"]) {
            let kind = Table.kinds(entry["intent"])[0]
            let task: PhoneTask = try Table.read(Table.with(tasks["home"].list.first { $0["id"] == entry["intent"]["task"] }!, entry["with"]))
            for snapshot in [PhoneSnapshot.task(task), .board(try board(task))] {
                #expect(PhoneIntentLedger.evidence(kind, snapshot).map { "\($0)" } == entry["says"].text, "\(entry["name"])")
            }
        }
    }

    private func board(_ tasks: PhoneTask...) throws -> PhoneBoard {
        var board: PhoneBoard = try Table.read(.object(["seq": .number(41), "tasks": .array([]), "projects": .array([])]))
        board.tasks = tasks
        return board
    }

    @Test func drawsACrewmatesLinesAsTheWindowDoes() throws {
        let crew = table["crew"], home: PhoneCrew = try Table.read(crew["home"])
        for fold in crew["folds"].list {
            let shown = PhoneIntentFold.crew(home, Table.ledger(fold["intents"].list).intents)
            #expect(shown.lines.map { PhoneJSON.array([.string($0.words ?? $0.kind), .bool($0.sending)]) } == fold["shows"].list, "\(fold["name"])")
        }
        for entry in crew["evidence"].list {
            let held: PhoneCrew = try Table.read(Table.with(crew["home"], .object(["lines": entry["lines"]])))
            let says = PhoneIntentLedger.evidence(Table.kinds(entry["intent"])[0], .crew(held))
            #expect(says.map { "\($0)" } == entry["says"].text, "\(entry["name"])")
        }
    }

    @Test func settlesPressesAsTheWindowDoes() throws {
        let cases = table["settles"]["cases"].list
        #expect(!cases.isEmpty)
        for entry in cases {
            var ledger = PhoneIntentLedger()
            var ids: [String: Int] = [:], told: [String] = [], welcome = 1
            for (place, step) in entry["steps"].list.enumerated() {
                let id = step["press"].text.flatMap { ids[$0] } ?? 0
                var ended: [PhoneIntentLedger.Ended] = []
                switch step["do"].text {
                case "press": ids[step["press"].text!] = ledger.add(Table.kinds(step["intent"])[0])
                case "accept": ended = ledger.step(.accepted(id, welcome: welcome))
                case "refuse": ended = ledger.step(.refused(id))
                case "lose": ended = ledger.step(.lost(id, welcome: welcome))
                case "wait": ended = ledger.step(.waited(id))
                case "open": ledger.recordOpened(step["task"].text!)
                case "close": ended = ledger.step(.recordClosed(step["task"].text!))
                case "see":
                    if step["read"].text == "after" { welcome += 1 }
                    ended = ledger.step(.heard(try snapshot(step), welcome: step["read"].text == "replayed" ? .min : welcome))
                default: Issue.record("This phone knows no step \(step["do"])")
                }
                let name = { (id: Int) in ids.first { $0.value == id }?.key ?? "?" }
                told += ended.filter { $0.end == .refused || $0.end == .unconfirmed }.map { name($0.intent.id) }
                let at = "\(entry["name"]), step \(place + 1), \(step["do"])"
                if step["pending"] != .null { #expect(ledger.drawn.map { name($0.id) } == step["pending"].list.compactMap(\.text), "\(at): drawn") }
                if step["told"] != .null { #expect(told == step["told"].list.compactMap(\.text), "\(at): told") }
            }
        }
    }

    private func snapshot(_ step: PhoneJSON) throws -> PhoneSnapshot {
        if step["cards"] != .null { return .cards(try step["cards"].list.map { try PhoneCard(Table.of(table["home"], $0)) }) }
        if let card = step["thread"].text {
            let messages = step["messages"].list.map { PhoneJSON.object(["who": .string("captain"), "text": $0]) }
            return .thread(card: card, .object(["cardId": .string(card), "messages": .array(messages)]))
        }
        if step["crew"] != .null {
            let lines = step["lines"].list.enumerated().map { place, words in
                PhoneJSON.object(["id": .string("s-\(place)"), "kind": .string("sent"), "from": .string("captain"), "text": words])
            }
            return .crew(try Table.read(.object(["taskId": step["crew"], "earlier": .number(0), "lines": .array(lines)])))
        }
        if step["turn"] != .null { return .turn(try Table.read(step["turn"])) }
        if step["board"]["without"] != .null { return .board(try board()) }
        if step["board"] != .null { return .board(try board(Table.read(Table.of(table["tasks"]["home"], step["board"])))) }
        return .task(try Table.read(Table.of(table["tasks"]["home"], step["record"])))
    }
}

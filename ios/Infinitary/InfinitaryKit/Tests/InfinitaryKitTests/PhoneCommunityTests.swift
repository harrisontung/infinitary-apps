import Foundation
import Testing
@testable import InfinitaryKit

/// INF-17153's approved plan, "Community on the phone apps": "A phone that may only read, or is out of reach, sends no
/// add", which the approved plan for its tabs carries to every press of Find, Added and Mine. Android's
/// `PhoneCommunityTest` holds the same.
@MainActor @Suite struct PhoneCommunityTests {
    private typealias Press = PhoneCommunityPage.Press

    /// A computer's end of one connection: it greets the phone with `access` and what it can answer, answers Community's
    /// reads and presses as the first mate's computer does, and keeps the presses that reach it. A silent one never greets.
    final class Computer: PhoneSocket, @unchecked Sendable {
        private let home = PhoneSampleHome(), socket: PhoneSampleSocket
        private let access: String, answers: [String], silent: Bool
        private let lock = NSLock()
        private var asked: [String] = []

        init(access: String = "full", answers: [String], silent: Bool = false) {
            self.access = access; self.answers = answers; self.silent = silent
            socket = home.connect()
        }

        /// The presses that reached it since they were last taken, each as its channel and what it named.
        func taken() -> [String] { lock.withLock { defer { asked = [] }; return asked } }

        private static var reads: [String: Any] {
            [
                PhoneRequest.listingFind.rawValue: [
                    "state": "ready", "readAt": 1_798_000_000_000, "shared": ["panel": 0, "runbook": 0],
                    "found": ["panel": 0, "runbook": 0], "rows": [Any](),
                ],
                PhoneRequest.star.rawValue: ["starred": false],
                PhoneRequest.runbooks.rawValue: [Any](),
                PhoneRequest.addedPanels.rawValue: [Any](),
                PhoneRequest.listingsMine.rawValue: [Any](),
            ]
        }
        private static var presses: [String: Any] {
            [
                PhoneRequest.listingAdd.rawValue: ["state": "asking", "cardId": "card-add"],
                PhoneRequest.addedUpdate.rawValue: ["went": "asking", "card": "card-update"],
                PhoneRequest.addedTurnOn.rawValue: [Any](),
                PhoneRequest.runbookRemove.rawValue: [Any](),
                PhoneRequest.addedPanelRemove.rawValue: [Any](),
                PhoneRequest.share.rawValue: ["started": true, "taskId": "task-1", "title": "Share", "already": false],
            ]
        }

        func send(_ message: URLSessionWebSocketTask.Message) async throws {
            guard !silent, case .string(let text) = message,
                  let frame = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return }
            func answer(_ value: Any) throws { try say(["t": "result", "id": frame["id"] ?? 0, "ok": true, "value": value]) }
            let channel = frame["channel"] as? String ?? ""
            if frame["t"] as? String == "hello" {
                try say(["t": "welcome", "epoch": UUID().uuidString, "seq": 0, "catchUp": "reload", "access": access,
                         "protocolVersion": PhoneContract.version, "changes": [PhoneContract.catchUpShown] + answers])
            } else if let said = Self.presses[channel] {
                let args = frame["args"] as? [Any] ?? []
                let named = (args.first as? String) ?? (args.first as? [String: String]).map { item in
                    ["kind", "id", "ask"].compactMap { item[$0] }.joined(separator: " ")
                } ?? ""
                lock.withLock { asked.append("\(channel) \(named)") }
                try answer(said)
            } else if let said = Self.reads[channel] {
                try answer(said)
            } else {
                try await socket.send(message)
            }
        }
        private func say(_ frame: [String: Any]) throws {
            socket.deliver(String(decoding: try JSONSerialization.data(withJSONObject: frame), as: UTF8.self))
        }
        func receive() async throws -> URLSessionWebSocketTask.Message { try await socket.receive() }
        func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) { socket.sendPing(pongReceiveHandler: pongReceiveHandler) }
        func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) { socket.cancel(with: closeCode, reason: reason) }
        var closeCode: URLSessionWebSocketTask.CloseCode { .invalid }
    }

    private func until(_ what: String, _ done: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(20)
        while !done() {
            try #require(ContinuousClock.now < deadline, "Waited too long for \(what)")
            try await Task.sleep(for: .milliseconds(1))
        }
    }

    private struct Case: CustomStringConvertible {
        let access: String, inReach: Bool, finds: Bool, keeps: Bool, opened: Bool
        var description: String {
            "access \(access), \(inReach ? "in reach" : "out of reach"), Find \(finds ? "answered" : "too new"), Added and Mine \(keeps ? "answered" : "too new"), \(opened ? "read before" : "unread")"
        }
        static let all = ["full", "read"].flatMap { access in
            [true, false].flatMap { inReach in
                [true, false].flatMap { finds in
                    [true, false].flatMap { keeps in
                        [true, false].map { Case(access: access, inReach: inReach, finds: finds, keeps: keeps, opened: $0) }
                    }
                }
            }
        }
    }

    /// Every press a side offers, what it sends the computer, and the card its answer names.
    private static let presses: [(side: PhoneCommunity.Side, press: Press, sends: String, card: String?)] = [
        (.find, press(.add, "runbook"), "\(PhoneRequest.listingAdd.rawValue) item", "card-add"),
        (.find, press(.update, "panel"), "\(PhoneRequest.addedUpdate.rawValue) item", "card-update"),
        (.added, press(.update, "runbook"), "\(PhoneRequest.addedUpdate.rawValue) item", "card-update"),
        (.added, press(.turnOn, "panel"), "\(PhoneRequest.addedTurnOn.rawValue) item", nil),
        (.added, press(.remove, "runbook"), "\(PhoneRequest.runbookRemove.rawValue) item", nil),
        (.added, press(.remove, "panel"), "\(PhoneRequest.addedPanelRemove.rawValue) item", nil),
        (.mine, press(.share, "panel"), "\(PhoneRequest.share.rawValue) panel item", nil),
        (.mine, press(.takeBack, "runbook"), "\(PhoneRequest.share.rawValue) runbook item take-back", nil),
    ]
    private static func press(_ kind: Press.Kind, _ item: String) -> Press {
        Press(kind: kind, id: "item", item: item, label: "", name: "", ask: nil)
    }

    /// Formal verification, bounded check: each access the computer gives (full, read) × in reach or out of reach × a
    /// computer that has Find or is too old for it × one that has Added and Mine or is too old for them × each side read
    /// before or not × each of the 8 presses the sides offer, 256 cases, on the real session. The rule: a phone sends a
    /// press only in reach of a computer that answers its side and lets the phone change things.
    @Test func aPhoneThatMayOnlyReadOrIsOutOfReachSendsNoPress() async throws {
        #expect(Case.all.count * Self.presses.count == 256)
        for one in Case.all {
            var computers: [Computer] = []
            let answers = (one.finds ? [PhoneContract.communityFind] : []) + (one.keeps ? [PhoneContract.communityTabs] : [])
            let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "Studio"),
                                          phone: nil, sampleHome: nil, dialer: {
                let computer = Computer(access: one.access, answers: answers, silent: !computers.isEmpty)
                computers.append(computer)
                return computer
            })
            let community = PhoneCommunity(session: session, script: nil)
            session.start()
            defer { session.stop() }
            try await until("the first board, \(one)") { session.readsCurrent }
            if one.opened {
                for side in PhoneCommunity.Side.allCases { await community.choose(side) }
                await community.choose(.find)
                await community.read(fresh: true)
            }
            if !one.inReach {
                computers[0].cancel(with: .goingAway, reason: nil)
                try await until("out of reach, \(one)") { session.contact != "in-reach" }
            }
            for (side, press, sends, card) in Self.presses {
                await community.choose(side)
                let raised = await community.press(press, on: "row")
                let goes = one.access == "full" && one.inReach && (side == .find ? one.finds : one.keeps)
                #expect(computers.flatMap { $0.taken() } == (goes ? [sends] : []), "\(press.kind) on \(side), \(one)")
                #expect(raised == (goes ? card : nil), "\(press.kind) on \(side), \(one)")
            }
        }
    }
}

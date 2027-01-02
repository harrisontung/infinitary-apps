import Foundation
import Testing
@testable import InfinitaryKit

/// INF-20509's ask: a press made while the phone reconnects is refused at the press, in words, and nothing is queued or
/// sent later; Settings presses leave in the order made (docs/ios.md, "Changes show at the tap"). Android's
/// `PhonePressSettleTest` and `PhoneSettingsTest` hold the same.
@MainActor @Suite struct PhonePressReachTests {
    /// A computer that keeps the changes that reach it and answers each only when it is told to; one that is `silent`
    /// never greets, so the phone stays reconnecting. The sample home answers every read.
    final class Computer: PhoneSocket, @unchecked Sendable {
        private let home = PhoneSampleHome(), socket: PhoneSampleSocket, silent: Bool
        private let lock = NSLock()
        private var kept: [(id: Int, said: String)] = []
        private var answered = 0
        private static let changes = [PhoneRequest.projectConfigure.rawValue, PhoneRequest.run.rawValue]

        init(silent: Bool = false) { self.silent = silent; socket = home.connect() }

        /// What each change that reached it asked, in the order they came.
        var asked: [String] { lock.withLock { kept.map(\.said) } }

        func answerNext() throws {
            let id = try lock.withLock { () -> Int in
                let next = try #require(kept.count > answered ? kept[answered] : nil, "No change waits for an answer")
                answered += 1
                return next.id
            }
            let frame: [String: Any] = ["t": "result", "id": id, "ok": true, "value": [String: Any]()]
            socket.deliver(String(decoding: try JSONSerialization.data(withJSONObject: frame), as: UTF8.self))
        }

        func send(_ message: URLSessionWebSocketTask.Message) async throws {
            guard !silent, case .string(let text) = message,
                  let frame = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return }
            if let channel = frame["channel"] as? String, Self.changes.contains(channel) {
                let said = String(decoding: try JSONSerialization.data(withJSONObject: frame["args"] ?? [Any](), options: .sortedKeys), as: UTF8.self)
                lock.withLock { kept.append((frame["id"] as? Int ?? 0, said)) }
            } else { try await socket.send(message) }
        }
        func receive() async throws -> URLSessionWebSocketTask.Message { try await socket.receive() }
        func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) { socket.sendPing(pongReceiveHandler: pongReceiveHandler) }
        func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) { socket.cancel(with: closeCode, reason: reason) }
        var closeCode: URLSessionWebSocketTask.CloseCode { .invalid }
    }

    /// The sample home's greeting renames the computer the phone joined as Studio.
    private static let outOfReach = "Sample computer is out of reach. Nothing will be sent later."

    /// The first connection reaches `first`; every one after it reaches a computer that never greets.
    private func joined(_ first: Computer) async throws -> ReadOnlySession {
        var dialed = false
        let session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "Studio"),
                                      phone: nil, sampleHome: nil, dialer: {
            defer { dialed = true }
            return dialed ? Computer(silent: true) : first
        })
        session.start()
        try await wait("The phone never read the cards") { session.readsCurrent && session.canChange }
        return session
    }

    private func wait(_ why: Comment, until met: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(20)
        while !met() {
            try #require(ContinuousClock.now < deadline, why)
            try await Task.sleep(for: .milliseconds(1))
        }
    }

    @Test func aTaskPressMadeWhileReconnectingIsRefusedInWordsAndNeverSent() async throws {
        let computer = Computer(), session = try await joined(computer)
        defer { session.stop() }
        computer.cancel(with: .goingAway, reason: nil)
        try await wait("The phone never saw the drop") { !session.canChange }
        let presses: [(PhoneIntent.Kind, String)] = [
            (.queue(task: "task-lights"), "queue-task"), (.unqueue(task: "task-lights"), "unqueue-task"), (.drop(task: "task-lights"), "drop-task"),
        ]
        for (kind, move) in presses {
            await #expect(throws: (any Error).self) { try await session.change(kind, .run, args: ["task-lights", move]) }
            #expect(session.changeNotice?.words == Self.outOfReach, "\(move)")
            #expect(session.drawnIntents.isEmpty, "\(move) is not left drawn")
        }
        #expect(computer.asked.isEmpty)
    }

    @Test func aSettingsPressBehindAnotherWaitsItsTurnAndIsNeverSentAfterADrop() async throws {
        let computer = Computer(), session = try await joined(computer)
        defer { session.stop() }
        let settings = PhoneSettings(session: session, script: nil)
        let first = Task { await settings.configure("phone-website", .object(["rigor": .string("reviewed")])) }
        try await wait("The first press never left") { computer.asked.count == 1 }
        let second = Task { await settings.configure("phone-website", .object(["autonomy": .bool(true)])) }
        let third = Task { await settings.configure("phone-website", .object(["autonomy": .bool(false)])) }
        try computer.answerNext()
        try await wait("The second press never followed the first's answer") { computer.asked.count == 2 }
        #expect(computer.asked[0].contains("reviewed"))
        computer.cancel(with: .goingAway, reason: nil)
        _ = await (first.value, second.value, third.value)
        #expect(computer.asked.count == 2, "The third is never sent")
        #expect(settings.problem == Self.outOfReach)
    }

    @Test func aSettingsPressMadeWhileReconnectingSaysWhyItWasRefused() async throws {
        let computer = Computer(), session = try await joined(computer)
        defer { session.stop() }
        let settings = PhoneSettings(session: session, script: nil)
        computer.cancel(with: .goingAway, reason: nil)
        try await wait("The phone never saw the drop") { !session.canChange }
        await settings.setRule("rule-friday", "resume")
        #expect(settings.problem == Self.outOfReach)
    }
}

import Foundation
import Testing
@testable import InfinitaryKit

/// What the app adds to the computer's own steps (docs/ios.md, "Subscriptions from the phone"): it asks the owner once
/// for each `confirm`, sends each request as the script gives it, hands typed words only to the sign-in and prompt the
/// field names, never to the script, and tells the script what came back. The script stand-in answers from a list;
/// what each step says is `phoneSignIn.test.ts`'s, and the rules across every order
/// `phone-sign-in-rules.bounded.test.ts`'s. Android's PhoneSubscriptionsTest reads the same.
@MainActor @Suite struct PhoneSubscriptionsTests {
    /// A first mate's computer that answers the sign-in requests itself; the sample home answers every other read.
    final class Computer: PhoneSocket, @unchecked Sendable {
        private let home = PhoneSampleHome(), socket: PhoneSampleSocket
        private let lock = NSLock()
        private var said: [(channel: String, args: PhoneJSON)] = []
        /// Requests left unanswered, as while an install runs or a connection is about to go.
        let holds: Set<String>
        init(holds: Set<PhoneRequest> = []) { self.holds = Set(holds.map(\.rawValue)); socket = home.connect() }

        func asked(_ request: PhoneRequest) -> [PhoneJSON] {
            lock.withLock { said.filter { $0.channel == request.rawValue }.map(\.args) }
        }
        func send(_ message: URLSessionWebSocketTask.Message) async throws {
            guard case .string(let text) = message,
                  let frame = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return }
            let own: Set<String> = [PhoneRequest.accountAdd.rawValue, PhoneRequest.authAnswer.rawValue, PhoneRequest.installClient.rawValue]
            if frame["t"] as? String == "hello" {
                say(["t": "welcome", "epoch": "sign-ins", "seq": 0, "catchUp": "reload", "access": "full",
                     "protocolVersion": PhoneContract.version, "changes": [PhoneContract.namedSignIns]])
            } else if let channel = frame["channel"] as? String, own.contains(channel) {
                let args = try PhoneJSON.read(frame["args"] ?? [])
                lock.withLock { said.append((channel, args)) }
                if !holds.contains(channel) { say(["t": "result", "id": frame["id"] ?? 0, "ok": true, "value": ["ok": true]]) }
            } else { try await socket.send(message) }
        }
        func say(_ frame: [String: Any]) {
            socket.deliver(String(decoding: (try? JSONSerialization.data(withJSONObject: frame)) ?? Data(), as: UTF8.self))
        }
        func receive() async throws -> URLSessionWebSocketTask.Message { try await socket.receive() }
        func sendPing(pongReceiveHandler: @escaping @Sendable (Error?) -> Void) { socket.sendPing(pongReceiveHandler: pongReceiveHandler) }
        func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) { socket.cancel(with: closeCode, reason: reason) }
        var closeCode: URLSessionWebSocketTask.CloseCode { .invalid }
    }

    @MainActor final class Harness {
        let computer: Computer, session: ReadOnlySession
        private(set) var subscriptions: PhoneSubscriptions!
        private(set) var events: [PhoneJSON] = []
        private(set) var reasons: [String] = []
        private(set) var copied: [String] = []

        /// `says` is what the script answers by the event's type, its last answer again once the list runs out; any
        /// other event draws nothing. Each event comes back as text to copy, the one way out of the script.
        init(_ says: [String: [String]] = [:], holds: Set<PhoneRequest> = [], answers: [PhoneBrowserGate.Answer] = [.yes]) async throws {
            let computer = Computer(holds: holds)
            self.computer = computer
            session = ReadOnlySession(mac: JoinedMac(addresses: [], pin: String(repeating: "a", count: 43), deviceID: "phone-1", name: "harbor"),
                                      phone: nil, sampleHome: nil, dialer: { computer })
            let table = says.map { "\"\($0.key)\":[\($0.value.joined(separator: ","))]" }.joined(separator: ",")
            let script = """
            var says = {\(table)};
            var PhoneSettingsWords = {
              language: function () {},
              page: function (name, input) {
                if (name !== "signIn") return JSON.stringify({ title: "Connect", line: "", choices: [], box: "Connect a subscription first" });
                var event = JSON.parse(input).event, list = says[event.type] || [];
                var out = (list.length > 1 ? list.shift() : list[0]) || {};
                return JSON.stringify({ state: { at: "flow" }, step: out.step,
                  effects: [{ do: "copy", text: "event:" + JSON.stringify(event) }].concat(out.effects || []) });
              },
            };
            """
            subscriptions = PhoneSubscriptions(session: session, script: script, gate: { [weak self] reason in
                guard let self else { return .no }
                reasons.append(reason)
                return answers[reasons.count - 1]
            }, copy: { [weak self] text in
                // A request still out when its test ends comes back with nobody left to tell.
                guard let self else { return }
                guard text.hasPrefix("event:") else { copied.append(text); return }
                if let event = try? JSONDecoder().decode(PhoneJSON.self, from: Data(text.dropFirst(6).utf8)) { events.append(event) }
            })
            session.start()
            try await until("The phone never reached the computer") { self.session.contact == "in-reach" && !self.session.awaitsAnswer }
        }
        func event(_ type: String) -> PhoneJSON? { events.last { $0["type"].text == type } }
        func until(_ why: Comment, _ done: () -> Bool) async throws {
            let deadline = ContinuousClock.now + .seconds(20)
            while !done() {
                try #require(ContinuousClock.now < deadline, why)
                try await Task.sleep(for: .milliseconds(1))
            }
        }
    }

    private static let asksForKey = """
    "step":{"id":"flow","title":"Connect","lines":[],"choices":[],"links":[],"buttons":[],"field":{"label":"Key","secret":true,\
    "send":"Submit","sending":false,"answer":{"signInId":"one","promptId":"p1"}}}
    """
    private static func confirm(_ id: String) -> String {
        "{\"effects\":[{\"do\":\"confirm\",\"id\":\"\(id)\",\"reason\":\"Connect Grok on harbor\"}]}"
    }
    private static let add = #"{"effects":[{"do":"send","id":"one","channel":"inf:accounts:add","args":["xai"]}]}"#

    @Test func asksItsOwnerOnceAndSendsOnlyWhatTheScriptGives() async throws {
        let t = try await Harness(["connect": [Self.confirm("one")], "confirmed": [Self.add]])
        defer { t.session.stop() }
        t.subscriptions.connect("xai", from: .home)
        try await t.until("The answer never came back") { t.event("sent") != nil }
        #expect(t.reasons == ["Connect Grok on harbor"])
        #expect(t.event("confirmed")?["answer"].text == "yes")
        #expect(t.event("confirmed")?["id"].text == "one")
        #expect(t.computer.asked(.accountAdd) == [.array([.string("xai")])])
        #expect(t.event("sent")?["ok"].flag == true)
    }

    @Test func saysNoAndAPhoneWithNoLockApart() async throws {
        let t = try await Harness(["connect": [Self.confirm("one"), Self.confirm("two")]], answers: [.no, .noLock])
        defer { t.session.stop() }
        for (id, answer) in [("one", "no"), ("two", "no-lock")] {
            t.subscriptions.connect("xai", from: .home)
            try await t.until("The phone never said \(answer)") { t.event("confirmed")?["id"].text == id }
            #expect(t.event("confirmed")?["answer"].text == answer)
        }
        #expect(t.computer.asked(.accountAdd).isEmpty)
    }

    @Test func typedWordsReachOnlyTheSignInItsFieldNames() async throws {
        let t = try await Harness(["connect": ["{\(Self.asksForKey)}"], "answered": ["{\(Self.asksForKey)}"]], holds: [.authAnswer])
        defer { t.session.stop() }
        t.subscriptions.connect("openrouter", from: .settings)
        t.subscriptions.enter("the-key")
        t.subscriptions.enter("the-key")
        #expect(t.subscriptions.sending)
        try await t.until("The key never left") { !t.computer.asked(.authAnswer).isEmpty }
        // The connection goes before the computer answers.
        t.computer.cancel(with: .goingAway, reason: nil)
        try await t.until("The phone never said the answer was lost") { t.event("answered") != nil }
        #expect(t.computer.asked(.authAnswer) == [.array([.string("p1"), .string("the-key"), .string("one")])])
        #expect(!t.subscriptions.sending)
        #expect(t.event("answered")?["away"].flag == true)
        let heard = String(decoding: try JSONEncoder().encode(t.events), as: UTF8.self)
        #expect(!heard.contains("the-key"), "The script never holds what was typed")
    }

    @Test func opensOnlyAWebPageAndCopiesTheCode() async throws {
        let t = try await Harness(["press": [
            "{\(Self.asksForKey),\"effects\":[{\"do\":\"copy\",\"text\":\"WDJB\"},{\"do\":\"open\",\"url\":\"tel:5550100\"}]}",
            "{\(Self.asksForKey),\"effects\":[{\"do\":\"open\",\"url\":\"https://auth.openai.com/codex/device\"}]}",
        ]])
        defer { t.session.stop() }
        t.subscriptions.press("copy-open")
        #expect(t.copied == ["WDJB"])
        #expect(t.subscriptions.page == nil)
        t.subscriptions.press("open")
        #expect(t.subscriptions.page?.absoluteString == "https://auth.openai.com/codex/device")
    }

    @Test func anInstallNeverCountsAsAComputerThatStoppedAnswering() async throws {
        let t = try await Harness(["press": [
            #"{"effects":[{"do":"send","id":"install","channel":"inf:auth:install-client","args":["claude"]}]}"#,
        ]], holds: [.installClient])
        defer { t.session.stop() }
        t.subscriptions.press("install")
        try await t.until("The install was never asked for") { !t.computer.asked(.installClient).isEmpty }
        try await t.until("The install counts as an answer still owed") { !t.session.awaitsAnswer }
        #expect(t.event("sent") == nil)
    }

    @Test func readsARunningSignInAgainOnReturn() async throws {
        let t = try await Harness()
        t.subscriptions.returned()
        #expect(t.events.isEmpty, "Nothing runs, so nothing is asked")
        t.subscriptions.connect("xai", from: .home)
        t.subscriptions.returned()
        #expect(t.events.last?["type"].text == "reached")
        t.computer.say(["t": "push", "seq": 1, "channel": PhoneRequest.authFlow.rawValue, "payload": ["signInId": "one"]])
        try await t.until("The pushed step never reached the script") { t.event("flow") != nil }
        #expect(t.event("flow")?["flow"]["signInId"].text == "one")
        t.session.stop()
        t.subscriptions.returned()
        #expect(t.events.last?["type"].text == "look")
    }
}

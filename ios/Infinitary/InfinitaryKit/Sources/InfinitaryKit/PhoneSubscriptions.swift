import Foundation
import Observation

/// One step of connecting, renewing or managing a subscription, as the computer's script answers it
/// (src/renderer/src/settings/phoneSignIn.ts, `PhoneSignInStep`).
public struct PhoneSignInStep: Decodable, Sendable, Equatable {
    public struct Choice: Decodable, Sendable, Equatable, Identifiable {
        public let id: String
        public let label: String
        public let note: String?
    }
    public struct Field: Decodable, Sendable, Equatable {
        /// The one sign-in and prompt the typed words are for.
        public struct Answer: Decodable, Sendable, Equatable { public let signInId: String; public let promptId: String }
        public let label: String
        public let placeholder: String?
        public let value: String?
        public let secret: Bool
        public let send: String
        public let sending: Bool
        public let answer: Answer?
    }
    public struct Page: Decodable, Sendable, Equatable { public let label: String; public let url: String }
    public struct Button: Decodable, Sendable, Equatable, Identifiable {
        public enum Tone: String, Decodable, Sendable { case primary, plain, danger }
        public let id: String
        public let label: String
        public let tone: Tone
        public let busy: Bool?
    }
    public let id: String
    public let title: String
    public let lines: [String]
    public let problem: String?
    public let code: String?
    public let command: String?
    public let choices: [Choice]
    public let field: Field?
    public let links: [Page]
    public let buttons: [Button]
    public let waiting: String?
    public let foot: String?
}

/// Home on a first mate with no usable subscription (`PhoneSignInHome`).
public struct PhoneSignInHome: Decodable, Sendable, Equatable {
    public let title: String
    public let line: String
    public let choices: [PhoneSignInStep.Choice]
    /// What the message box says in place of taking words.
    public let box: String
    public let problem: String?
}

/// Subscriptions from the phone (docs/ios.md, "Subscriptions from the phone"). The computer's script holds every rule
/// and sentence; this asks the owner's yes, carries requests and hands typed answers to the one sign-in that asked.
/// The sign-in runs and stays on the computer. Everything here is in memory alone.
@MainActor @Observable public final class PhoneSubscriptions {
    /// The owner's own check on this phone, asked with what it is for.
    public typealias Gate = @MainActor (_ reason: String) async -> PhoneBrowserGate.Answer
    /// Which screen shows the steps, so one sheet is up at a time.
    public enum Place: Sendable { case home, settings }

    public private(set) var step: PhoneSignInStep?
    public private(set) var home: PhoneSignInHome?
    public private(set) var place: Place = .home
    /// The provider's page, shown in a browser inside the app until the person closes it.
    public var page: URL?

    @ObservationIgnored private let session: ReadOnlySession
    @ObservationIgnored private let words: PhoneSettingsWords?
    @ObservationIgnored private let gate: Gate
    @ObservationIgnored private let copy: @MainActor (String) -> Void
    @ObservationIgnored private var state: PhoneJSON = .null
    @ObservationIgnored private var accounts: PhoneJSON = .array([])
    @ObservationIgnored private var providers: PhoneJSON = .array([])
    @ObservationIgnored private var devices: PhoneJSON = .array([])
    @ObservationIgnored private var moreAtHome = false
    /// The prompt whose typed answer left, until the computer's next step takes its place.
    private var answering: String?

    private struct Output: Decodable {
        struct Effect: Decodable {
            let `do`: String
            let id: String?
            let reason: String?
            let channel: String?
            let args: [PhoneJSON]?
            let url: String?
            let text: String?
        }
        let state: PhoneJSON
        let step: PhoneSignInStep?
        let effects: [Effect]
    }

    public init(session: ReadOnlySession, script: String?, gate: @escaping Gate, copy: @escaping @MainActor (String) -> Void) {
        self.session = session
        words = script.flatMap { PhoneSettingsWords(script: $0) }
        self.gate = gate
        self.copy = copy
        session.onSignInFlow = { [weak self] flow in self?.happen("flow", ["flow": flow]) }
    }

    /// Home shows the way to a first subscription in place of an empty stage.
    public var leadsHome: Bool { session.firstRun?.gateOpen == true && home != nil }
    /// The computer runs the sign-ins this phone starts, and this phone may start one.
    public var manages: Bool { session.homeNamesSignIns && session.canChange }
    /// The typed answer is on its way.
    public var sending: Bool {
        guard let field = step?.field else { return false }
        return field.sending || (answering != nil && field.answer?.promptId == answering)
    }

    // MARK: What the person does

    public func connect(_ provider: String? = nil, device: String? = nil, from place: Place) {
        self.place = place
        happen("connect", Self.given(["providerId": provider, "deviceId": device]))
    }

    public func manage(_ account: String, device: String? = nil, from place: Place) {
        self.place = place
        happen("manage", Self.given(["accountId": account, "deviceId": device]))
    }

    /// A card's Sign in, by the account's key across computers. The account may be one this phone has not read yet.
    public func signInAgain(_ key: String) async {
        place = .home
        await read()
        happen("again", ["account": .string(key)])
    }

    public func press(_ id: String) { happen("press", ["id": .string(id)]) }

    /// One of Home's own choices.
    public func pressHome(_ id: String) {
        if id == "more" { moreAtHome = true; buildHome(); return }
        place = .home
        happen("connect")
        press(id)
    }

    /// Typed words go to the one sign-in and prompt the field names; an address or a name goes to the script.
    public func enter(_ text: String) {
        guard let field = step?.field, !sending else { return }
        guard let answer = field.answer else { happen("typed", ["value": .string(text)]); return }
        answering = answer.promptId
        Task {
            var back: [String: PhoneJSON] = ["promptId": .string(answer.promptId), "ok": .bool(true)]
            do { _ = try await session.request(.authAnswer, args: [answer.promptId, text, answer.signInId], as: PhoneJSON.self) }
            catch {
                if answering == answer.promptId { answering = nil }
                back["ok"] = .bool(false)
                back.merge(Self.failure(error)) { $1 }
            }
            happen("answered", back)
        }
    }

    public func close() { if step != nil { happen("closed") } }

    // MARK: What the computer says

    /// Reads the accounts, the providers and the other computers again. One out of reach keeps the last reading.
    public func read() async {
        async let accounts = ask(.accounts), providers = ask(.providers), shown = ask(.devicesShown)
        let read = (await accounts, await providers)
        let devices = await shown?["shown"].flag == true ? await ask(.deviceSignIns) : nil
        guard !Task.isCancelled else { return }
        if let value = read.0 { self.accounts = value }
        if let value = read.1 { self.providers = value }
        if let devices { self.devices = .array(devices.list) }
        if step != nil { happen("look") }
        buildHome()
    }

    /// The connection changed, or the app is in front again: a running sign-in is read by its name.
    public func returned() {
        guard state != .null else { return }
        happen(session.contact == "in-reach" ? "reached" : "look")
        buildHome()
    }

    private func buildHome() {
        guard let words else { return }
        home = (try? words.page("signInHome", ["facts": facts, "more": .bool(moreAtHome)], as: PhoneSignInHome.self)) ?? home
    }

    private var facts: PhoneJSON {
        .object([
            "home": .string(session.mac.name),
            "takes": .bool(session.homeNamesSignIns || session.contact != "in-reach"),
            "canChange": .bool(session.canChange || session.contact != "in-reach"),
            "reached": .bool(session.contact == "in-reach"),
            "accounts": accounts, "providers": providers, "devices": devices,
        ])
    }

    private func happen(_ type: String, _ fields: [String: PhoneJSON] = [:]) {
        guard let words else { return }
        var event = fields
        event["type"] = .string(type)
        event["fresh"] = .string(UUID().uuidString)
        guard let out = try? words.page("signIn", ["state": state, "event": .object(event), "facts": facts], as: Output.self) else { return }
        state = out.state
        step = out.step
        if step == nil { page = nil }
        if let answering, step?.field?.answer?.promptId != answering { self.answering = nil }
        for effect in out.effects { run(effect) }
    }

    private func run(_ effect: Output.Effect) {
        switch effect.do {
        case "confirm":
            guard let id = effect.id, let reason = effect.reason else { return }
            Task {
                let answer: String = switch await gate(reason) { case .yes: "yes"; case .no: "no"; case .noLock: "no-lock" }
                happen("confirmed", ["id": .string(id), "answer": .string(answer)])
            }
        case "send":
            guard let id = effect.id, let request = effect.channel.flatMap(PhoneRequest.init(rawValue:)) else { return }
            send(id, request, effect.args ?? [])
        case "open":
            if let url = effect.url.flatMap(URL.init(string:)), ["https", "http"].contains(url.scheme ?? "") { page = url }
        case "copy": if let text = effect.text { copy(text) }
        case "refresh": Task { await read() }
        default: break
        }
    }

    private func send(_ id: String, _ request: PhoneRequest, _ args: [PhoneJSON]) {
        Task {
            var back: [String: PhoneJSON] = ["id": .string(id)]
            do {
                // An install takes minutes, which never counts as a computer that stopped answering.
                back["value"] = try await session.request(request, args: args.map { try $0.foundation }, as: PhoneJSON.self,
                                                          waits: request != .installClient)
                back["ok"] = .bool(true)
            } catch {
                back["ok"] = .bool(false)
                back.merge(Self.failure(error)) { $1 }
            }
            happen("sent", back)
        }
    }

    private func ask(_ request: PhoneRequest) async -> PhoneJSON? {
        try? await session.request(request, as: PhoneJSON.self)
    }

    private static func failure(_ error: Error) -> [String: PhoneJSON] {
        switch error {
        case PhoneError.unavailable, PhoneError.unconfirmed: ["away": .bool(true)]
        default: ["error": .string(error.localizedDescription)]
        }
    }

    private static func given(_ fields: [String: String?]) -> [String: PhoneJSON] {
        fields.compactMapValues { $0.map(PhoneJSON.string) }
    }
}

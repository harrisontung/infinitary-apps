import Foundation

/// What a card's page and a panel's page read from the computer, each read waiting until it is in reach.
extension ReadOnlySession {
    /// INF-5531 piece 2: a crewmate card's page whose body reads live hears each push a panel's page hears, and each
    /// reload, until `stopHearingReads` with the returned id.
    public func hearReads(push: @escaping (String, PhoneJSON) -> Void, resync: @escaping () -> Void) -> UUID {
        let id = UUID()
        readPages[id] = (push, resync)
        return id
    }
    public func stopHearingReads(_ id: UUID) { readPages[id] = nil }

    /// INF-3830 piece 2: one of the asks a panel's page makes, on a channel the generated list allows. A read waits for
    /// the computer to be in reach and asks again after a reconnect, so a panel out of reach keeps what it last drew; a
    /// change is sent once and never repeated.
    public func panelAsk(_ channel: PhonePanelRequest, _ args: [PhoneJSON]) async throws -> PhoneJSON {
        try await panelAnswer(channel, args, Self.value)
    }

    /// `panelAsk` for a page: the answer as the JSON the page parses in its own process. A whole board handed over as web
    /// values held the main thread for about a second each time a panel read it (docs/ios.md, "What may run on the main
    /// thread").
    public func panelAskText(_ channel: PhonePanelRequest, _ args: [PhoneJSON]) async throws -> String {
        try await panelAnswer(channel, args, Self.text)
    }

    private func panelAnswer<Made: Sendable>(
        _ channel: PhonePanelRequest, _ args: [PhoneJSON], _ make: @Sendable (Data) async throws -> Made
    ) async throws -> Made {
        guard servesPanels else { throw PhoneError.unavailable }
        if channel.changes {
            let answer = try await answered(channel.rawValue, changes: true, args)
            do { return try await make(answer) } catch { throw PhoneError.unconfirmed }
        }
        return try await readOnceInReach {
            let answer = try await self.answered(channel.rawValue, changes: false, args)
            do { return try await make(answer) } catch { throw PhoneError.invalidReply }
        }
    }

    /// INF-1059: a card's own file (a picture, typeface or part of a recording) waits for contact rather than failing
    /// for good. The stage draws a card from the first cards read while the other first reads are still out, and a
    /// reconnect or a trip to the background fails every ask in flight; such an ask is sent again once in reach.
    public func read(_ channel: PhoneCardRequest, _ args: [PhoneJSON]) async throws -> PhoneJSON {
        guard !channel.changes else { return try await ask(channel, args) }
        return try await readOnceInReach {
            let answer = try await self.answered(channel.rawValue, changes: false, args)
            do { return try await Self.value(answer) } catch { throw PhoneError.invalidReply }
        }
    }

    private func answered(_ channel: String, changes: Bool, _ args: [PhoneJSON]) async throws -> Data {
        let answer = try await invoke(channel, changes: changes, args: args.map { try $0.foundation })
        try Task.checkCancellation()
        return answer
    }

    @concurrent private nonisolated static func value(_ answer: Data) async throws -> PhoneJSON {
        try JSONDecoder().decode(PhoneJSON.self, from: answer)
    }

    @concurrent private nonisolated static func text(_ answer: Data) async throws -> String {
        guard let text = String(data: answer, encoding: .utf8) else { throw PhoneError.invalidReply }
        return text
    }

    private func readOnceInReach<Made>(_ read: () async throws -> Made) async throws -> Made {
        var asked = -1
        while true {
            try await inReach(after: asked)
            asked = reaches
            do { return try await read() }
            catch PhoneError.unavailable { continue }
        }
    }

    /// Returns once contact is in-reach on a reach other than `asked`; throws if cancelled or this phone was removed.
    private func inReach(after asked: Int) async throws {
        while contact != "in-reach" || reaches == asked {
            if removed { throw PhoneError.unavailable }
            let id = UUID()
            try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                    if Task.isCancelled { continuation.resume(throwing: CancellationError()) } else { reachWaiters[id] = continuation }
                }
            } onCancel: {
                Task { @MainActor in self.reachWaiters.removeValue(forKey: id)?.resume(throwing: CancellationError()) }
            }
        }
    }

    func wakeReachWaiters() {
        let waiters = reachWaiters; reachWaiters = [:]
        for continuation in waiters.values { continuation.resume() }
    }
}

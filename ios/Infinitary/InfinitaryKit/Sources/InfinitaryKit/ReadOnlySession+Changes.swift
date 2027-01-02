import Foundation

/// The captain's own changes: each shows at once and is accepted, refused or left unconfirmed (docs/ios.md).
extension ReadOnlySession {
    // MARK: INF-2553, the captain's direction B: every tap shows at once and settles on the home's evidence.

    /// Sends a card change and shows it at once. A refusal takes it back with the home's words in `changeNotice` and
    /// runs `restore`; a lost result keeps it shown until a snapshot read after reconnecting settles it. Nothing is
    /// queued or sent again.
    @discardableResult
    public func change(_ kind: PhoneIntent.Kind, _ channel: PhoneCardRequest, _ args: [PhoneJSON],
                       restore: (@MainActor () -> Void)? = nil) async throws -> PhoneJSON {
        let id = begin(kind, restore)
        do {
            let result = try await ask(channel, args)
            if let refusal = result["refusal"].text { refuse(id, refusal); throw PhoneRequestError(refusal) }
            accept(id)
            if channel == .act { noteUsage(.cardAnswered) }
            return result
        } catch { settle(id, after: error); throw error }
    }

    /// The same for a message, a start, an interrupt or a steer, each answered as accepted or not.
    public func change(_ kind: PhoneIntent.Kind, _ channel: PhoneRequest, args: [Any],
                       restore: (@MainActor () -> Void)? = nil) async throws {
        let id = begin(kind, restore)
        do {
            let answer: PhoneAnswer = try await request(channel, args: args)
            if !answer.ok {
                let words = answer.text ?? PhoneMessages.phoneSessionChangeFailed(computer: mac.name)
                refuse(id, words); throw PhoneError.refused(words)
            }
            accept(id)
            if channel == .converse { noteUsage(.messageSent) }
        } catch { settle(id, after: error); throw error }
    }

    /// The change a task's move is drawn as, or nil for one only the computer can judge: it shows working and predicts
    /// nothing. Done names the note it reads away unless that note's own button says it closes the task.
    public func press(_ move: String, on task: PhoneTask) -> PhoneIntent.Kind? {
        switch move {
        case "start-task", "start-anyway", "continue-task": .start(task: task.id, move: move)
        case "drop-task", "stop-task": .drop(task: task.id)
        case "queue-task": .queue(task: task.id)
        case "unqueue-task": .unqueue(task: task.id)
        case "dismiss-question": .finish(task: task.id, ending: .dismissQuestion)
        case "answer-done":
            .finish(task: task.id, ending: .answerDone, note: task.answerNoteId.flatMap { note in
                cards.first { $0.id == note }?.noteCloses == true ? nil : note
            })
        default: nil
        }
    }

    /// Takes back the newest message (INF-6763's plan, part 3): the strip reads it Reverted at the tap, and settles on
    /// the last turn the computer sends next. A refusal takes the mark back with the phone's words for it.
    public func takeBack(ask: String) async {
        guard canTakeBack else { return }
        let id = begin(.takeBack(ask: ask), nil)
        do {
            let result: PhoneTakeBackResult = try await request(.takeBack, args: [["askId": ask]])
            guard result.holds else { refuse(id, PhoneMessages.refuseNoMessageToRevert()); return }
            accept(id)
            readTurn()
        } catch { settle(id, after: error) }
    }

    /// Interrupts the turn this phone shows, by its id: one that ended meanwhile is left alone. The home's own push says
    /// what came of it, so a press that failed leaves the button to press again.
    public func interruptFirstmate() async {
        guard let turn = firstmateTurn, !turn.isStopping else { return }
        let _: PhoneJSON? = try? await request(.interruptFirstmate, args: [["turnId": turn.id]])
    }

    /// Puts an interrupted message back to the first mate. Pressed on another screen first, it is gone from there too,
    /// so either answer reads the last turn again.
    public func tryAgain(ask: String) async {
        let answer: PhoneJSON? = try? await request(.tryAgain, args: [["askId": ask]])
        if answer != nil { readTurn() }
    }

    /// A message that replaces the newest one (`replaces` on `inf:converse`): the computer takes that one back as it
    /// keeps this one, so the strip shows both at the tap, and a refusal takes both back.
    public func replace(_ ask: String, with send: PhoneIntent.Kind, args: [Any],
                        restore: (@MainActor () -> Void)? = nil) async throws {
        let mark = begin(.takeBack(ask: ask), nil)
        do {
            try await change(send, .converse, args: args, restore: restore)
            accept(mark)
        } catch {
            // The message says why it was not sent, so the mark on the one it replaces goes without words of its own.
            let lost = if case PhoneError.unconfirmed = error { true } else { error is CancellationError }
            if step(lost ? .lost(mark, welcome: welcomes) : .refused(mark), words: nil) { refold() }
            throw error
        }
    }

    /// A record's task or transcript as the screens show it, with the pending intents drawn over it.
    public func shown(_ task: PhoneTask) -> PhoneTask { PhoneIntentFold.task(task, drawnIntents) }
    public func shown(_ crew: PhoneCrew) -> PhoneCrew { PhoneIntentFold.crew(crew, drawnIntents) }

    /// A message to the first mate is on its way: the last turn shows it, marked sending.
    public var messageSending: Bool { drawnIntents.contains { if case .send = $0.kind { true } else { false } } }

    /// The last turn the home holds, which a message sent now follows; the ones still on their way settle before it.
    public var turnMark: PhoneTurnMark? { PhoneTurnMark(syncedTurn) }

    /// A record on screen draws its own reading, so a change to its task waits for that reading as well as the board's.
    public func recordOpened(_ task: String) { ledger.recordOpened(task) }
    public func recordClosed(_ task: String) { if step(.recordClosed(task)) { refold() } }

    /// How long an accepted change may wait for the snapshot that shows it.
    static let acceptedWait: Duration = .seconds(15)

    private func begin(_ kind: PhoneIntent.Kind, _ restore: (@MainActor () -> Void)?) -> Int {
        let id = ledger.add(kind)
        guard let intent = ledger.intent(id) else { return id }
        if let restore { restorers[id] = restore }
        changeNotice = nil
        if let place = intent.place { takenBack[place] = nil }
        drawnIntents = ledger.drawn
        refold()
        return id
    }

    /// One thing that happened to the pending changes. A change that ends unmade says why, with the home's `words` for a
    /// refusal, and gives back what it was typed from. Whether what is drawn changed, for the caller to fold again.
    @discardableResult
    func step(_ event: PhoneIntentLedger.Event, words: String? = PhoneError.unconfirmed.localizedDescription) -> Bool {
        let answered: Int? = switch event {
        case .accepted(let id, _), .refused(let id), .lost(let id, _): id
        default: nil
        }
        for (intent, end) in ledger.step(event).map({ ($0.intent, $0.end) }) {
            if intent.state == .sent, intent.kind.press != nil, intent.id != answered { unanswered[intent.id] = intent; continue }
            let restore = restorers.removeValue(forKey: intent.id)
            guard end == .refused || end == .unconfirmed else { continue }
            restore?()
            if let words = end == .refused ? words : PhoneError.unconfirmed.localizedDescription { say(words, at: intent) }
        }
        if let answered, let intent = unanswered.removeValue(forKey: answered) {
            let restore = restorers.removeValue(forKey: answered)
            if case .refused = event {
                restore?()
                if let words { say(words, at: intent) }
            }
        }
        let drawn = ledger.drawn
        guard drawn.map(\.id) != drawnIntents.map(\.id) else { return false }
        drawnIntents = drawn
        return true
    }

    /// The home accepted it. The snapshot that holds the change retires it; one that never comes lets it go quietly.
    func accept(_ id: Int) {
        if step(.accepted(id, welcome: welcomes)) { refold() }
        guard ledger.intent(id)?.state == .accepted else { return }
        // Ids are never reused, so a reconnect in between leaves the wait to end as it would have.
        Task { [weak self] in
            try? await Task.sleep(for: Self.acceptedWait)
            guard let self, self.step(.waited(id)) else { return }
            self.refold()
        }
    }

    private func settle(_ id: Int, after error: Error) {
        switch error {
        case PhoneError.unconfirmed, is CancellationError: if step(.lost(id, welcome: welcomes)) { refold() }
        case PhoneError.unavailable: refuse(id, changeRefusal ?? error.localizedDescription)
        default: refuse(id, error.localizedDescription)
        }
    }

    private func refuse(_ id: Int, _ words: String) { if step(.refused(id), words: words) { refold() } }

    /// Whether what the captain pressed on the drawn card may go. One pressed while a newer version waits for their
    /// typing to stop sends nothing: that version comes up, and the notice says why (`PhoneTypedCard`).
    public func takesPress(on drawn: PhoneCard) -> Bool {
        guard !cardDrafts.typed.takesPress(on: drawn) else { return true }
        say(PhoneMessages.phoneCardsSwipeNotSentChanged(), place: drawn.id)
        return false
    }

    /// A press whose question is gone is said at the message box, where what it carried went.
    func say(_ words: String, at intent: PhoneIntent) {
        say(words, place: stands(intent.kind) ? intent.place : PhoneIntent.messagePlace)
    }

    public func say(_ words: String, place: String?) {
        changeNotice = PhoneChangeNotice(words: words, place: place)
        if let place { takenBack[place] = words }
    }

    /// `save-unconfirmed`: the change is made, but the computer's disk did not confirm its save.
    func saySaveUnconfirmed() { changeNotice = PhoneChangeNotice(words: PhoneMessages.recordNotOnDisk()) }

    /// The upright pill showed the notice, so its place's line has nothing left unseen to say.
    public func noticeShown(_ change: PhoneChangeNotice) {
        guard changeNotice == change, let place = change.place else { return }
        takenBack[place] = nil
    }
}

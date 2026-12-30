import Foundation
import Observation

/// Settings → Community on the phone (docs/ios.md, "Community"): Find, Added and Mine, read from the computer, and the
/// project's own pages, which need no computer. The computer's own script answers the page as it answers the others.
/// Unlike them, this page builds out of reach and with no answer at all, so its links always show, and it asks for a
/// side only while that side shows, since the ask may reach the public list on GitHub.
@MainActor @Observable public final class PhoneCommunity {
    public enum Side: String, CaseIterable, Sendable { case find, added, mine }
    public enum Reach: String, CaseIterable, Sendable { case ready, away, older, sample }

    /// What Find is asked: the words typed, and one kind when the person chose it.
    private struct Question: Equatable {
        var words = ""
        var kind: String?

        var json: PhoneJSON { .object(["words": .string(words)].merging(kind.map { ["kind": .string($0)] } ?? [:]) { $1 }) }

        func ask(after: String?, fresh: Bool) -> [String: Any] {
            // The computer counts the most words it takes in UTF-16 units, as its own field does.
            var ask: [String: Any] = ["words": String(decoding: words.utf16.prefix(PhoneLimits.listedWords), as: UTF16.self)]
            if let kind { ask["kind"] = kind } else { ask["each"] = true }
            if let after { ask["after"] = after }
            if fresh { ask["read"] = "newest" }
            return ask
        }
    }

    public private(set) var page: PhoneCommunityPage?
    public private(set) var side = Side.find
    /// The rows whose press waits for the computer's answer.
    public private(set) var pressing: Set<String> = []
    /// The words in the find field.
    public var words: String { question.words }

    @ObservationIgnored private let session: ReadOnlySession
    @ObservationIgnored private let script: PhoneSettingsWords?
    private var question = Question()
    /// The question last answered and its pages, which trail the one asked by an answer.
    @ObservationIgnored private var answered = Question()
    @ObservationIgnored private var pages: [PhoneJSON] = []
    /// Find's opening answer, drawn at once when the page opens again.
    @ObservationIgnored private var opening: [PhoneJSON] = []
    /// How many pages the person asked to see, which a later reading brings back.
    @ObservationIgnored private var wanted = 1
    @ObservationIgnored private var growing = false
    @ObservationIgnored private var runbooks = PhoneJSON.null
    @ObservationIgnored private var panels = PhoneJSON.null
    @ObservationIgnored private var mine = PhoneJSON.null
    @ObservationIgnored private var starred = false
    @ObservationIgnored private var asking = false
    @ObservationIgnored private var failed: Set<Side> = []
    /// What each row's last press answered, by the row's id.
    @ObservationIgnored private var said: [String: PhoneJSON] = [:]
    /// The newest read's number, Find's newest ask's and the newest one drawn, and Mine's newest ask's: a late answer
    /// never covers a newer one.
    @ObservationIgnored private var reading = 0
    @ObservationIgnored private var asked = 0
    @ObservationIgnored private var drawn = 0
    @ObservationIgnored private var askedMine = 0

    init(session: ReadOnlySession, script: PhoneSettingsWords?) {
        self.session = session
        self.script = script
    }

    /// Whether the side shown takes a press now: in reach of a computer that answers the side and lets this phone change
    /// things.
    public var canPress: Bool { session.canChange && reach(side) == .ready }

    /// What stands between this phone and a side. A computer out of reach has not said whether it has one.
    public func reach(_ side: Side) -> Reach {
        if session.isSample { return .sample }
        guard session.contact == "in-reach" else { return .away }
        return (side == .find ? session.homeFindsShared : session.homeKeepsOwn) ? .ready : .older
    }

    public func build() {
        guard let script else { return }
        page = (try? script.page("community", [
            "side": .string(side.rawValue),
            "reach": .object(["find": .string(reach(.find).rawValue), "own": .string(reach(.mine).rawValue)]),
            "asking": .bool(asking),
            "failed": .object(Dictionary(uniqueKeysWithValues: Side.allCases.map { ($0.rawValue, .bool(failed.contains($0))) })),
            "question": question.json,
            "answered": pages.isEmpty ? .null : .object(["question": answered.json, "pages": .array(pages)]),
            "runbooks": runbooks, "panels": panels, "mine": mine, "said": .object(said), "starred": .bool(starred),
            "home": .string(session.mac.name), "now": .number(Date().timeIntervalSince1970 * 1000),
        ], as: PhoneCommunityPage.self)) ?? page
    }

    // MARK: - Reading

    /// Reads the side shown. `fresh` has the computer ask for the public list again first rather than read its kept copy.
    public func read(fresh: Bool) async {
        guard reach(side) == .ready else { build(); return }
        reading += 1
        let turn = reading
        asking = true
        build()
        async let star = fresh ? try? session.request(.star, as: PhoneJSON.self) : nil
        // How a made item stands is read from the public list, so Mine follows a list read again.
        if fresh || side == .find { await look(fresh: fresh) }
        switch side {
        case .find: break
        case .added: await readAdded()
        case .mine: await readMine()
        }
        if turn == reading { asking = false; build() }
        // The star's line changes in place once it is known; no side waits for it.
        if let answer = await star { starred = answer["starred"].flag; build() }
    }

    /// Asks Find's question again, down to the page the person had reached.
    private func look(fresh: Bool = false) async {
        guard reach(.find) == .ready else { return }
        asked += 1
        let turn = asked, question = question
        do {
            var pages = [try await find(question, fresh: fresh)]
            while pages.count < wanted, let next = pages.last?["next"].text { pages.append(try await find(question, after: next)) }
            // A newer question was answered while the list was read again: it is asked of the newer list.
            guard turn > drawn else { if fresh { await look() }; return }
            draw(pages, of: question)
            drawn = turn
        } catch {
            guard turn > drawn, !Self.wentAway(error) else { return }
            drawn = turn
            failed.insert(.find)
        }
        build()
    }

    private func find(_ question: Question, after: String? = nil, fresh: Bool = false) async throws -> PhoneJSON {
        try await session.request(.listingFind, args: [question.ask(after: after, fresh: fresh)], as: PhoneJSON.self)
    }

    private func draw(_ pages: [PhoneJSON], of question: Question) {
        self.pages = pages
        answered = question
        failed.remove(.find)
        if question == Question() { opening = pages }
    }

    private func readAdded() async {
        guard reach(.added) == .ready else { return }
        do {
            async let books = session.request(.runbooks, as: PhoneJSON.self)
            async let added = session.request(.addedPanels, as: PhoneJSON.self)
            (runbooks, panels) = try await (books, added)
            failed.remove(.added)
        } catch {
            if !Self.wentAway(error) { failed.insert(.added) }
        }
    }

    private func readMine() async {
        guard reach(.mine) == .ready else { return }
        askedMine += 1
        let turn = askedMine
        do {
            let answer = try await session.request(.listingsMine, as: PhoneJSON.self)
            guard turn == askedMine else { return }
            let open = Self.open(mine), stillOpen = Self.open(answer)
            mine = answer
            failed.remove(.mine)
            // A share task that closed may have changed the public list, which was last read before that.
            if !open.subtracting(stillOpen).isEmpty {
                build()
                await look(fresh: true)
                await readMine()
            }
        } catch {
            if turn == askedMine, !Self.wentAway(error) { failed.insert(.mine) }
        }
    }

    /// The made items whose share task is open.
    private static func open(_ mine: PhoneJSON) -> Set<String> {
        Set(mine.list.filter { $0["open"].text != nil }.map { "\($0["kind"].text ?? "")-\($0["id"].text ?? "")" })
    }

    /// The connection or the page went first, which says nothing of what was asked.
    private static func wentAway(_ error: Error) -> Bool {
        switch error {
        case PhoneError.unavailable, PhoneError.unconfirmed, is CancellationError: true
        default: false
        }
    }

    // MARK: - Asking

    public func choose(_ side: Side) async {
        guard side != self.side else { return }
        self.side = side
        await read(fresh: false)
    }

    public func find(_ words: String) async {
        guard words != question.words else { return }
        question.words = words
        await askAnew()
    }

    /// Shows one kind alone, or every kind for `all`, as the page's own choices name them.
    public func choose(kind: String) async {
        let kind = kind == "all" ? nil : kind
        guard kind != question.kind else { return }
        question.kind = kind
        await askAnew()
    }

    private func askAnew() async {
        wanted = 1
        build()
        await look()
    }

    /// The rows a section left out: its kind alone, or that kind's next page.
    public func more(_ section: PhoneCommunityPage.Section) async {
        guard let more = section.more else { return }
        guard !more.alone else { await choose(kind: section.id); return }
        guard !growing, reach(.find) == .ready, let next = pages.last?["next"].text else { return }
        growing = true
        defer { growing = false }
        let was = drawn, question = answered
        wanted = pages.count + 1
        do {
            let page = try await find(question, after: next)
            // Another answer was drawn meanwhile, or the question changed, so these rows may not follow its last.
            guard was == drawn, question == self.question else { await look(); return }
            draw(pages + [page], of: question)
        } catch {
            guard !Self.wentAway(error) else { return }
            failed.insert(.find)
        }
        build()
    }

    /// Puts the page back as it opens, once the person leaves it.
    public func restart() {
        side = .find
        question = Question()
        answered = Question()
        pages = opening
        wanted = 1
        said = [:]
        // An answer still on its way is of what was asked before.
        drawn = asked
        build()
    }

    // MARK: - Pressing

    /// Sends a row's press, and answers with the card the computer put up for it, if any. Nothing is added or made public
    /// here: that card's own choice does.
    public func press(_ press: PhoneCommunityPage.Press, on row: String) async -> String? {
        guard canPress, !pressing.contains(row) else { return nil }
        pressing.insert(row)
        defer { pressing.remove(row) }
        said[row] = nil
        build()
        var raised: String?
        do {
            let answer = try await send(press)
            said[row] = .object(["kind": .string(press.kind.rawValue), "answer": answer])
            // An Add names the card it put up `cardId`, and an Update `card`.
            raised = answer["cardId"].text ?? answer["card"].text
        } catch {
            // The connection went first: what the press did shows once the side is read again.
            if !Self.wentAway(error) {
                said[row] = .object(["kind": .string(press.kind.rawValue), "answer": .null, "failed": .string(error.localizedDescription)])
            }
        }
        build()
        if raised == nil { await read(fresh: false) }
        return raised
    }

    private func send(_ press: PhoneCommunityPage.Press) async throws -> PhoneJSON {
        switch press.kind {
        // The computer fetches the item's files before it answers, which can outlast the wait that ends a connection.
        case .add: try await session.request(.listingAdd, args: [press.id], as: PhoneJSON.self, waits: false)
        case .update: try await session.request(.addedUpdate, args: [press.id], as: PhoneJSON.self, waits: false)
        case .turnOn: try await session.request(.addedTurnOn, args: [press.id], as: PhoneJSON.self)
        case .remove: try await session.request(press.item == "panel" ? .addedPanelRemove : .runbookRemove, args: [press.id], as: PhoneJSON.self)
        case .share: try await session.request(.share, args: [["kind": press.item, "id": press.id]], as: PhoneJSON.self)
        case .takeBack: try await session.request(.share, args: [["kind": press.item, "id": press.id, "ask": "take-back"]], as: PhoneJSON.self)
        }
    }
}

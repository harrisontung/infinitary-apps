import Foundation

/// The menu on a host card's Allow button (docs/ios.md, "The Allow button's menu"): two or more yeses to one ask that
/// differ only in reach draw as one button and a menu of them, as the Mac's `allowMenu` (src/shared/allowMenu.ts) and
/// `AllowSplit` draw them. Each stays its own card action with its own id and effect. The button's words, the reach line,
/// the press and the throw toward the main side all read `drawn`, so none can name one yes and give another.
public struct PhoneAllowMenu: Equatable, Sendable {
    public struct Row: Hashable, Sendable, Identifiable {
        /// The yes's kind, such as `task`.
        public let id: String
        public let title: String
        /// How far the yes reaches, or why it cannot be picked here.
        public let detail: String?
        public let chosen: Bool
        public let enabled: Bool
        /// The yes lasts until the person ends it; the menu sets those apart.
        public let lasting: Bool
        /// What picking the row keeps in the card's draft; nil is the card's own start.
        public let pick: String?
    }

    public let rows: [Row]
    /// The yes the button names and its press gives, marked as the card's default: the Mac's footer draws it so.
    public let drawn: PhoneJSON
    /// The card with that one button in place of its yeses, which the footer, a tap and a throw read.
    public let card: PhoneCard
    /// What the picked yes covers and when it ends; nil where this phone's catalog cannot word all of it.
    public let reach: String?

    /// Nil where the card's own buttons stand: fewer than two rows, two yeses of one kind or a kind this phone does not
    /// know, or a computer that shares no pick (`homeTakes`).
    ///
    /// `signs` says whether this phone can give a yes; one it cannot stays a dim row, and a pick of it reads as the start.
    /// Where it can give none, the button names the card's own start and its press says where to give it.
    /// `armed` is the button a call's voice waits on a yes for, which is then the one the button names.
    public static func of(_ card: PhoneCard, picked: String?, armed: String? = nil, homeTakes: Bool,
                          signs: (PhoneJSON) -> Bool = { _ in true }) -> PhoneAllowMenu? {
        guard homeTakes, !card.isPast else { return nil }
        let yeses = card.actions.filter { $0["yes"] != .null }
        let kinds = yeses.map { $0["yes"]["kind"].text ?? "" }
        guard Set(kinds).count == kinds.count, kinds.allSatisfy({ rank($0) != nil }) else { return nil }
        let offered = yeses.sorted { rank(kind($0))! < rank(kind($1))! }
        let given = offered.filter(signs)
        guard let usual = offered.first(where: { $0["default"].flag }) ?? offered.first else { return nil }
        let start = given.first { $0["default"].flag } ?? given.first ?? usual
        let drawn = given.first { armed != nil && $0["id"].text == armed } ?? given.first { kind($0) == picked } ?? start
        var rows = offered.map { action in
            let yes = action["yes"], id = kind(action), enabled = signs(action)
            return Row(id: id, title: words(yes["row"]) ?? card.label(of: action) ?? "",
                       detail: enabled ? words(yes["detail"]) : PhoneMessages.phoneCardsChooseOnComputer(),
                       chosen: id == kind(drawn), enabled: enabled, lasting: PhoneContract.allowLasting.contains(id),
                       pick: id == kind(usual) ? nil : id)
        }
        for held in offered.flatMap({ $0["yes"]["without"].list }) {
            guard let id = held["kind"].text, rank(id) != nil, !rows.contains(where: { $0.id == id }), let title = words(held["row"]) else { continue }
            rows.append(Row(id: id, title: title, detail: words(held["why"]), chosen: false, enabled: false,
                            lasting: PhoneContract.allowLasting.contains(id), pick: nil))
        }
        guard rows.count > 1 else { return nil }
        rows.sort { rank($0.id)! < rank($1.id)! }
        let button = drawnButton(drawn)
        return PhoneAllowMenu(rows: rows, drawn: button,
                              card: card.with(actions: card.actions.filter { $0["yes"] == .null } + [button]),
                              reach: sentence(drawn["yes"]["reach"].list))
    }

    /// The card's body as a view that draws the menu shows it: without the lines that say how far each yes reaches, which
    /// the rows and the reach line say. The card alone decides it, never what this phone can sign, so a phone set up for
    /// approvals while the card shows keeps the body it drew.
    public static func body(_ card: PhoneCard, homeTakes: Bool) -> String {
        guard of(card, picked: nil, homeTakes: homeTakes) != nil else { return card.body }
        return card.body + "<style>\(PhoneContract.allowLinesHidden)</style>"
    }

    private static func rank(_ kind: String) -> Int? { PhoneContract.allowKinds.firstIndex(of: kind) }
    private static func kind(_ action: PhoneJSON) -> String { action["yes"]["kind"].text ?? "" }

    private static func drawnButton(_ action: PhoneJSON) -> PhoneJSON {
        guard case .object(var fields) = action else { return action }
        fields["default"] = .bool(true)
        fields["variant"] = .string("primary")
        fields["labelSaid"] = action["yes"]["button"]
        return .object(fields)
    }

    private static func words(_ said: PhoneJSON) -> String? {
        guard said != .null, let data = try? JSONEncoder().encode(said), let fact = try? JSONDecoder().decode(PhoneSaid.self, from: data) else { return nil }
        return PhoneWords.word(fact)
    }

    /// Several facts as one line, as the Mac's `wordSentence` joins them; nil when any of them cannot be worded.
    private static func sentence(_ parts: [PhoneJSON]) -> String? {
        let worded = parts.compactMap(words)
        guard !worded.isEmpty, worded.count == parts.count else { return nil }
        return PhoneWords.sentence(worded.joined(separator: " "))
    }
}

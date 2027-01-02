import Foundation
import Testing
@testable import InfinitaryKit

/// One Allow button with a menu on an approval card (docs/ios.md, "The Allow button's menu"). The ask: "we should give the
/// "allow" button a dropdown to select "which kind of yes", rather than adding more and more buttons", and on phones, "A yes
/// this phone cannot sign stays listed, dim, saying to choose it on a computer."
@MainActor struct PhoneAllowMenuTests {
    enum Kind: String, CaseIterable { case once, task, always }
    static let words: [Kind: String] = [.once: "Allow only this time", .task: "Allow for this task", .always: "Always allow"]
    static let button: [Kind: String] = [.once: "allowButtonOnce", .task: "secretsAllowTask", .always: "secretsAllowAlways"]
    /// The action each yes runs, named apart from its kind so that neither can stand in for the other.
    static let runs: [Kind: String] = [.once: "run-1", .task: "run-2", .always: "run-3"]

    /// A yes; one `held` is a decision only the computer makes, as `PhoneSecrets.onComputer` reads it.
    static func yes(_ kind: Kind, start: Bool, held: Bool) -> PhoneJSON {
        .object([
            "id": .string(runs[kind]!), "label": .string(words[kind]!), "default": .bool(start),
            "effect": .object(["kind": .string("host"), "op": .string(held ? "secrets-decision" : "allow-cost")]),
            "yes": .object([
                "kind": .string(kind.rawValue), "row": .object(["m": .string("allowRowAlways")]),
                "detail": .object(["m": .string("secretsApprovalOnce")]), "button": .object(["m": .string(button[kind]!)]),
                "reach": .array([.object(["m": .string("allowReachRun")])]),
            ]),
        ])
    }

    static func subsets(_ kinds: [Kind]) -> [[Kind]] {
        (0..<(1 << kinds.count)).map { mask in kinds.indices.filter { mask & (1 << $0) != 0 }.map { kinds[$0] } }
    }

    /// Formal verification, bounded check (the approved plan's machine rule): "a press always gives the yes the button names,
    /// and never one the current card does not offer."
    ///
    /// Every set of the kinds once, task and always, each of them as the card's start, each of them signable here or not,
    /// with nothing picked, any of the three picked or one no card here offers, a call's voice waiting on none or on any of
    /// the three, on a computer that shares picks and one that does not. It reads the real footer (`PhoneAllowMenu`) and the
    /// real throw (`PhoneSwipeDecision`), and what each should name and run comes from the tables above. The other six kinds,
    /// four yeses at once and the computer's own check of the press are outside the bound.
    @Test func aPressGivesTheYesTheButtonNamesAndOnlyOneTheCardOffers() throws {
        var cases = 0, drawn = 0
        for offered in Self.subsets(Kind.allCases) where !offered.isEmpty {
            for start in offered {
                for held in Self.subsets(offered) {
                    let card = try PhoneCard(.object([
                        "id": .string("card-1"), "title": .string("Let “Label old issues” change octo/meterlab on GitHub?"), "author": .string("host"), "body": .string("<p>One change</p>"),
                        "actions": .array([.object(["id": .string("deny"), "label": .string("Not now"), "declines": .bool(true)])]
                            + offered.map { Self.yes($0, start: $0 == start, held: held.contains($0)) }),
                    ]))
                    for picked in [nil, "once", "task", "always", "place"] {
                        for voice in [nil] + Kind.allCases {
                            for takes in [true, false] {
                                cases += 1
                                let at = "\(offered) from \(start), held \(held), picked \(picked ?? "none"), voice \(voice?.rawValue ?? "none"), takes \(takes)"
                                let menu = PhoneAllowMenu.of(card, picked: picked, armed: voice.flatMap { Self.runs[$0] }, homeTakes: takes) { !PhoneSwipeDecision.onMac($0, on: card) }
                                guard takes, offered.count > 1 else { #expect(menu == nil, "\(at)"); continue }
                                drawn += 1
                                let here = offered.filter { !held.contains($0) }
                                let asked = [voice, picked.flatMap(Kind.init), start].compactMap { $0 }
                                let named = asked.first(where: here.contains) ?? here.first ?? start
                                let shown = try #require(menu, "\(at)")
                                let buttons = shown.card.actions.filter { $0["yes"] != .null }
                                #expect(buttons.map { shown.card.label(of: $0) } == [Self.words[named]], "\(at)")
                                #expect(buttons.map { $0["id"].text } == [Self.runs[named]], "\(at)")
                                #expect(shown.rows.filter(\.chosen).map(\.id) == [named.rawValue], "\(at)")
                                #expect(shown.rows.map(\.id) == offered.map(\.rawValue), "\(at)")
                                #expect(shown.rows.filter(\.enabled).map(\.id) == here.map(\.rawValue), "\(at)")
                                let main = PhoneSwipeDecision.resolve(shown.card, side: .towardMain, state: PhoneSwipeCardState())
                                if here.isEmpty { #expect(main == .resist(.onComputer), "\(at)") } else {
                                    guard case .pressAction(let action) = main else { Issue.record("\(at): \(main)"); continue }
                                    #expect(action["id"].text == Self.runs[named], "\(at)")
                                }
                                guard case .pressAction(let other) = PhoneSwipeDecision.resolve(shown.card, side: .towardOther, state: PhoneSwipeCardState())
                                else { Issue.record("\(at): the other side presses nothing"); continue }
                                #expect(other["id"].text == "deny", "\(at)")
                            }
                        }
                    }
                }
            }
        }
        // 3 cards of one yes over 2 held sets, 6 of two over 4 and 3 of three over 8.
        #expect(cases == (3 * 2 + 6 * 4 + 3 * 8) * 5 * 4 * 2)
        #expect(drawn == (6 * 4 + 3 * 8) * 5 * 4)
    }

    /// The approval cards as the first mate's computer builds them (Fixtures/PhoneAllowCards.json).
    static func card(_ name: String) throws -> PhoneCard {
        let url = try #require(Bundle.module.url(forResource: "PhoneAllowCards", withExtension: "json", subdirectory: "Fixtures"))
        return try PhoneCard(JSONDecoder().decode(PhoneJSON.self, from: Data(contentsOf: url))[name])
    }

    /// "with rows, order and words from the action's typed field", and a row's pick kept as its kind, or as nothing for the
    /// card's own start.
    @Test func theMenusRowsFollowTheCardsTypedYeses() throws {
        let menu = try #require(PhoneAllowMenu.of(try Self.card("integration"), picked: "task", homeTakes: true))
        #expect(menu.rows.map(\.id) == ["once", "task", "place"])
        #expect(menu.rows.map(\.title) == ["Only this time", "For this task", "Always here"])
        #expect(menu.rows.map(\.pick) == [nil, "task", "place"])
        #expect(menu.rows.map(\.lasting) == [false, false, true])
        #expect(menu.card.label(of: menu.drawn) == "Allow for this task")
        #expect(menu.reach?.contains("octo/harbour-charts") == true)
    }

    /// "on a Secrets card a phone signs at most a yes for one task, as today": the wider yes stays listed, dim, saying where.
    @Test func aYesThisPhoneCannotSignIsADimRowSayingWhere() throws {
        let menu = try #require(PhoneAllowMenu.of(try Self.card("secrets"), picked: "short", homeTakes: true) { $0["id"].text?.hasPrefix("allow-short") != true })
        #expect(menu.rows.map(\.id) == ["once", "short", "task", "always"])
        #expect(menu.rows.map(\.enabled) == [true, false, true, false])
        #expect(menu.rows.first { $0.id == "short" }?.detail == "Choose this on a computer")
        #expect(menu.card.label(of: menu.drawn) == "Allow for this task")
    }
}

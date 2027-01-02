import Testing
@testable import InfinitaryKit

/// A revision that lands while the captain types on a card waits for the typing to stop (docs/ios.md, "A revision while
/// you type"), and no press answers a version they have not seen.
@MainActor struct PhoneTypedCardTests {
    /// What can happen to a card, one step at a time.
    enum Step: CaseIterable { case type, typeElsewhere, stop, revise, reviseBack, note, end, reopen, leave, press }

    nonisolated static func card(_ face: String, opening: Int = 1, note: Int = 0, ended: Bool = false, id: String = "card-1") -> PhoneCard {
        PhoneCard(trusted: .object([
            "id": .string(id), "lifecycleId": .string("open-\(opening)"), "offerId": .string(face), "title": .string("Pick one"),
            "author": .string("firstmate"), "body": .string("<p>Pick one</p>"), "actions": .array([]), "note": .number(Double(note)),
            "ended": ended ? .object(["at": .number(1)]) : .null,
        ]))
    }

    /// The card as the computer last said it, and what the rules say the phone shows. It reads nothing of the code's own.
    struct Expected {
        var face = 0, opening = 1, note = 0, ended = false, present = true
        /// The face typed in since the caret took a box, while nothing but revisions happened.
        var typedIn: Int?
        var newest: PhoneCard { PhoneTypedCardTests.card("offer-\(face)", opening: opening, note: note, ended: ended) }
        var waits: Bool { typedIn.map { $0 != face } ?? false }
    }

    /// Formal verification, bounded check of three rules, over every order of up to five steps from the first typing or
    /// revision on:
    /// while the captain types in a card, the version they type in stays up, unless the card ends, opens anew or leaves;
    /// once the typing stops, the newest version shows;
    /// a press goes only from the newest version, and one that does not go shows that version.
    @Test func theVersionTypedInStandsAndNoPressAnswersAnUnseenOne() {
        var failures: [String] = [], cases = 0
        func follow(_ steps: [Step]) {
            let typed = PhoneTypedCard()
            var expected = Expected(), broughtUp = 0, brought = 0, standing: PhoneCard?
            typed.comesUp = { _ in brought += 1 }
            typed.cards([expected.newest])
            cases += 1
            for step in steps {
                switch step {
                case .type:
                    guard expected.present else { continue }
                    typed.types(in: typed.shown(expected.newest))
                    if expected.typedIn == nil, !expected.ended { expected.typedIn = expected.face; standing = expected.newest }
                case .typeElsewhere, .stop:
                    if step == .stop { typed.stops("card-1") } else { typed.types(in: Self.card("other", id: "card-2")) }
                    if expected.waits { broughtUp += 1 }
                    expected.typedIn = nil
                case .press:
                    guard expected.present else { continue }
                    let goes = typed.takesPress(on: typed.shown(expected.newest))
                    if goes == expected.waits { failures.append("\(steps): the press at \(step) \(goes ? "went" : "was refused")") }
                    if expected.waits { broughtUp += 1; expected.typedIn = nil }
                case .revise, .reviseBack, .note, .end, .reopen, .leave:
                    if step == .reopen { expected.opening += 1; expected.ended = false; expected.present = true; expected.typedIn = nil }
                    guard expected.present else { continue }
                    if step == .revise { expected.face += 1 }
                    if step == .reviseBack { expected.face = 0 }
                    if step == .note { expected.note += 1 }
                    if step == .end { expected.ended = true; expected.typedIn = nil }
                    if step == .leave { expected.present = false; expected.typedIn = nil }
                    typed.cards(expected.present ? [expected.newest] : [])
                }
                guard expected.present else { continue }
                if expected.typedIn != nil, !expected.waits { standing = expected.newest }
                let shown = typed.shown(expected.newest)
                if shown != (expected.waits ? standing : expected.newest) { failures.append("\(steps): the wrong version shows after \(step)") }
                if typed.waiting != expected.waits { failures.append("\(steps): the update mark is wrong after \(step)") }
                if brought != broughtUp { failures.append("\(steps): \(brought) versions came up, not \(broughtUp), after \(step)") }
            }
        }
        func every(_ steps: [Step], left: Int) {
            guard left > 0 else { follow(steps); return }
            for step in Step.allCases { every(steps + [step], left: left - 1) }
        }
        // An order's shorter beginnings are checked as it goes, so the longest orders cover them all.
        for first in [Step.type, .revise] { every([first], left: 4) }
        #expect(cases == 20_000)
        #expect(failures.isEmpty, "\(failures.count) failed, first: \(failures.first ?? "")")
    }

    /// Another screen's answer to a question only the waiting version asks starts that version, though the one typed in
    /// reads its own answers back without it.
    @Test func anotherScreensAnswerToTheWaitingVersionIsKeptForIt() async {
        let home = PhoneCardDraftsTests.Home()
        home.drafts.cards([Self.card("offer-0")])
        home.drafts.welcome([PhoneCardDraftsTests.draft("card-1", revision: 1)])
        let note = PhoneCardDraftsTests.crewNote("Bring the chart")
        home.drafts.typed.types(in: Self.card("offer-0"))
        home.drafts.read("card-1", answers: .array([note]))
        home.drafts.cards([Self.card("offer-1")])
        home.drafts.heard(PhoneCardDraftsTests.draft("card-1", revision: 2, answers: [PhoneCardDraftsTests.answer("harbour", "north")]))
        home.drafts.read("card-1", answers: .array([note]))
        home.drafts.typed.stops("card-1")
        #expect(home.drafts.fill("card-1").list.compactMap { $0["name"].text }.sorted() == ["crew_note", "harbour"])
    }
}

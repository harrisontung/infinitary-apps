import XCTest

/// The cards-revise part (scripts/phone-test-plan.ts): its test and the steps only it takes.
extension PhoneJourney {
    /// INF-2565, the captain: "when the card content gets updated, it will automatically flip to the card side, which is
    /// disruptive when the user is reading the chat thread. i don't think we should auto flip. at most we should show an
    /// indicator near the "< card" button to show there's an update".
    /// Data: a first mate card with two choices and a two-message thread, then the first mate's revision of its body,
    /// which carries its answer to the captain's question (INF-2225: a handoff line leaves the question waiting).
    /// Completion: the revision's own thread line and its answer reach the phone; the card still shows its back, Card
    /// carries the update's mark, and Card turns to a face that draws the revised body.
    /// Then the captain's ask that a card showing its thread still offers its minus: the thread's head carries the
    /// face's minus, with its words, and a press of it there puts the card aside, which the computer saves as minimized.
    func testRevisionKeepsTheThreadShowing() async throws {
        try await launchJoined()
        let fixture = try await home("flip-card")
        let title = try XCTUnwrap(fixture["title"] as? String)
        let mate = try XCTUnwrap(fixture["mate"] as? String)
        XCTAssertTrue(cardHeading(title).waitForPresence(timeout: 10), app.debugDescription)
        waitForShownBodyRevealed()
        let faceAside = app.buttons["put-aside-card"]
        XCTAssertTrue(faceAside.waitForPresence(timeout: 10), app.debugDescription)
        let asideLabel = faceAside.label
        let cue = app.buttons["thread-cue"]
        XCTAssertTrue(cue.waitForPresence(timeout: 10), app.debugDescription)
        reveal(cue); tapOnPhone(cue)
        let back = app.descendants(matching: .any).matching(identifier: "card-back").firstMatch
        XCTAssertTrue(back.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertTrue(back.staticTexts[mate].waitForPresence(timeout: 10), app.debugDescription)
        let count = app.staticTexts["thread-count"]
        XCTAssertEqual(count.label, "Thread\u{2003}2")
        picture("1-thread-open-before-revision")
        let revised = try await home("flip-card-revise")
        let added = try XCTUnwrap(revised["added"] as? String)
        XCTAssertNotEqual(fixture["offerId"] as? String, revised["offerId"] as? String, "The revision kept its offer")
        // The revision has reached the phone once the thread counts its "revised:" line and the answer after it, on
        // whichever side shows.
        let arrived = NSPredicate { _, _ in
            (count.exists && count.label == "Thread\u{2003}4") || (cue.exists && cue.label.hasSuffix("4"))
        }
        XCTAssertEqual(waitForPhonePredicate(arrived, object: nil, timeout: 20), .completed, app.debugDescription)
        picture("2-after-revision")
        XCTAssertTrue(back.exists, "A revision turned the card back to its face while its thread showed\n\(app.debugDescription)")
        let cardButton = app.buttons["thread-return"]
        XCTAssertTrue(cardButton.exists, "The back's Card button is gone after the revision")
        XCTAssertFalse(cue.exists, "The face's latest line shows after the revision, so the card turned to its face")
        XCTAssertEqual(cardButton.value as? String, "updated", "Card carries no mark for the revision behind the thread")
        reveal(cardButton); tapOnPhone(cardButton)
        XCTAssertTrue(app.webViews.staticTexts[added].waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertTrue(cue.waitForPresence(timeout: 10), app.debugDescription)
        picture("3-face-after-revision")
        reveal(cue); tapOnPhone(cue)
        XCTAssertTrue(back.waitForPresence(timeout: 10), app.debugDescription)
        let threadAside = app.buttons["thread-put-aside"]
        XCTAssertTrue(threadAside.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertEqual(threadAside.label, asideLabel, "The thread's minus names what the face's does")
        picture("4-thread-minus")
        tapOnPhone(threadAside)
        let threadTitle = app.staticTexts.matching(identifier: "thread-title")
            .matching(NSPredicate(format: "label == %@", title)).firstMatch
        XCTAssertTrue(threadTitle.waitForAbsence(timeout: 10), "The thread's minus left the card on Home\n\(app.debugDescription)")
        let aside = try await home("card-state", method: "GET")
        let listed = (aside["cards"] as? [[String: Any]] ?? []).first { $0["title"] as? String == title }
        XCTAssertEqual(listed?["minimized"] as? Bool, true, "The thread's minus did not minimize the card on the computer")
        picture("5-after-thread-minus")
        try await typesThroughARevision()
    }

    /// A revision that lands while the captain types in a card's own text box waits for the typing to stop
    /// (docs/ios.md, "A revision while you type").
    /// Data: a decision with a text box in its body, revised under its id halfway through the words typed there.
    /// Completion: the keyboard stays up and every letter lands on the version typed in, whose bar says `updated`; a choice
    /// pressed there leaves the card open on the computer, shows the revised body and keeps the words; pressed again, it goes.
    /// With the card up and revised again, the keyboard's Done alone shows the revision, with the words kept.
    private func typesThroughARevision() async throws {
        let card = try await home("typed-card")
        let title = try XCTUnwrap(card["title"] as? String), field = try XCTUnwrap(card["field"] as? String)
        let choice = app.buttons[try XCTUnwrap(card["choice"] as? String)].firstMatch
        XCTAssertTrue(cardHeading(title).waitForPresence(timeout: 10), app.debugDescription)
        waitForShownBodyRevealed()
        let note = app.webViews.textViews[field].firstMatch
        XCTAssertTrue(note.waitForPresence(timeout: 10), app.debugDescription)
        reveal(note)
        focusForPhoneTyping(note, in: app)
        app.typeText("Bring the ")
        let revision = try await home("typed-card-revise")
        let revised = app.webViews.staticTexts[try XCTUnwrap(revision["revised"] as? String)]
        let updated = app.buttons["card-update-waits"]
        XCTAssertTrue(updated.waitForPresence(timeout: 20), "The card typed in never said it was updated\n\(app.debugDescription)")
        app.typeText("tide chart")
        picture("6-typed-through-the-revision")
        XCTAssertEqual(note.value as? String, "Bring the tide chart", "Letters typed after the revision never reached the box")
        XCTAssertTrue(app.keyboards.firstMatch.exists, "The revision closed the keyboard\n\(app.debugDescription)")
        XCTAssertFalse(revised.exists, "The revision showed while the captain typed")
        tapOnPhone(choice)
        XCTAssertTrue(revised.waitForPresence(timeout: 10), "The refused press did not show the revision\n\(app.debugDescription)")
        XCTAssertTrue(updated.waitForAbsence(timeout: 10), "The card still says it waits to be updated")
        XCTAssertEqual(note.value as? String, "Bring the tide chart", "The revision lost the words typed on the earlier version")
        picture("7-revision-after-the-press")
        let open = try await home("card-state", method: "GET")
        XCTAssertTrue((open["cards"] as? [[String: Any]] ?? []).contains { $0["title"] as? String == title },
                      "A choice pressed on a version that had changed was taken")
        reveal(choice); tapOnPhone(choice)
        XCTAssertTrue(cardHeading(title).waitForAbsence(timeout: 20), "The choice pressed on the revision never went\n\(app.debugDescription)")
        try await undoRunsOut(closing: title)
        // Done puts the keyboard down and leaves the box focused in the page, and the revision then shows with no press.
        _ = try await home("typed-card")
        XCTAssertTrue(cardHeading(title).waitForPresence(timeout: 10), app.debugDescription)
        waitForShownBodyRevealed()
        reveal(note); focusForPhoneTyping(note, in: app)
        app.typeText("Bring a lamp")
        _ = try await home("typed-card-revise")
        XCTAssertTrue(updated.waitForPresence(timeout: 20), app.debugDescription)
        tapOnPhone(app.navigationBars.buttons["dismiss-phone-keyboard"])
        XCTAssertTrue(revised.waitForPresence(timeout: 10), "The revision never showed once Done ended the typing\n\(app.debugDescription)")
        XCTAssertEqual(note.value as? String, "Bring a lamp", "The revision lost the words typed before Done")
    }
}

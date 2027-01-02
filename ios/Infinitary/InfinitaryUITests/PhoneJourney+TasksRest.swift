import XCTest

/// The tasks-rest part (scripts/phone-test-plan.ts): its test and the steps only it takes.
extension PhoneJourney {
    /// INF-7344, the captain: "waits on a clock should count. my own put off should not". Started work only someone
    /// outside can move lists last in Working under Waiting on others, and the captain's own put-off under Put off by
    /// you, as on the Mac. Data: three started tasks (tests/helpers/phoneTasksRest.ts), one the crew still moves, one
    /// waiting on a caterer its crewmate declared outside, one the captain put off until their word.
    /// The moving task is high, the caterer's low and the put-off one urgent, so each row draws its mark and its label
    /// ends naming its priority.
    /// Completion: Tasks lists the moving task, then the Waiting on others sub-line over the caterer's task, then the Put
    /// off by you sub-line over the put-off task, photographed in both appearances.
    /// INF-16976's approved plan, part 2: "a Tasks and Your asks switch at the top of the Tasks tab". Your asks shows the
    /// one message that started the work with its open tasks and a "1 done" line a tap opens; a search by the message's
    /// own words keeps it; and a tap on a task opens its record.
    func testTasksRestAtWorkingsEnd() async throws {
        try await launchJoined()
        let fixture = try await home("tasks-rest-fixture")
        func id(_ name: String) throws -> String { try XCTUnwrap(fixture[name] as? String, "\(fixture)") }
        let words = try XCTUnwrap(fixture["words"] as? [String: String], "\(fixture)")
        let counted = app.buttons["task-\(try id("counted"))"]
        let others = app.buttons["task-\(try id("others"))"]
        let you = app.buttons["task-\(try id("you"))"]
        let othersLine = app.staticTexts["subline-others"], youLine = app.staticTexts["subline-you"]

        tab("Tasks")
        let list = app.scrollViews["tasks-list"]
        XCTAssertTrue(list.waitForPresence(timeout: 10), app.debugDescription)
        for element in [counted, othersLine, others, youLine, you] {
            XCTAssertTrue(element.waitForPresence(timeout: 20), "\(element) lists in Working\n\(fixture)\n\(app.debugDescription)")
        }
        XCTAssertEqual(othersLine.label, words["others"])
        XCTAssertEqual(youLine.label, words["you"])
        // The approved priority plan: each row names its priority as the Mac's row does; its drawn mark is hidden from
        // the row's label, so the pictures show it.
        for (row, level) in [(counted, "high"), (others, "low"), (you, "urgent")] {
            XCTAssertTrue(row.label.hasSuffix(", " + (try XCTUnwrap(words[level]))), "\(row.label) names \(level)")
        }
        revealForProbe(you, in: list)
        let order = [counted, othersLine, others, youLine, you].map(\.frame.minY)
        XCTAssertEqual(order, order.sorted(), "The moving task, then each sub-line over its task\n\(app.debugDescription)")
        try await appearances("tasks-rest", showing: list)
        try await yourAsks(fixture)
    }

    private func yourAsks(_ fixture: [String: Any]) async throws {
        func id(_ name: String) throws -> String { try XCTUnwrap(fixture[name] as? String, "\(fixture)") }
        let ask = try XCTUnwrap(fixture["ask"] as? [String: String], "\(fixture)")
        let askID = try XCTUnwrap(ask["id"]), words = try XCTUnwrap(ask["words"])
        let show = app.segmentedControls["tasks-show"]
        XCTAssertTrue(show.waitForPresence(timeout: 10), "The Tasks tab has its switch\n\(app.debugDescription)")
        tapOnPhone(show.buttons["Your asks"])

        let header = app.descendants(matching: .any)["ask-\(askID)"].firstMatch
        XCTAssertTrue(header.waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertTrue(header.label.contains(words) && header.label.contains("1 of 4 done"), header.label)
        let levels = try XCTUnwrap(fixture["words"] as? [String: String], "\(fixture)")
        for (name, level) in [("counted", "high"), ("others", "low"), ("you", "urgent")] {
            let line = app.buttons["ask-task-\(try id(name))"]
            XCTAssertTrue(line.waitForPresence(timeout: 10), "\(name) keeps a line\n\(app.debugDescription)")
            XCTAssertTrue(line.label.hasSuffix(", " + (try XCTUnwrap(levels[level]))), "\(line.label) names \(level)")
        }
        let done = app.buttons["ask-task-\(try id("done"))"], fold = app.buttons["ask-fold-\(askID)"]
        XCTAssertTrue(fold.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertEqual(fold.label, "1 done")
        XCTAssertFalse(done.exists, "Done work starts folded")
        let list = app.scrollViews["tasks-list"]
        try await appearances("tasks-asks", showing: list)
        tapOnPhone(fold)
        XCTAssertTrue(done.waitForPresence(timeout: 10), "The done line opens\n\(app.debugDescription)")
        waitForSteadyTarget(fold)
        picture("tasks-asks-open")

        pullDownOnPhone(list)
        let search = app.textFields["task-search"]
        XCTAssertTrue(search.waitForPresence(timeout: 10), app.debugDescription)
        focusForPhoneTyping(search, in: app); search.typeText("regattas")
        XCTAssertTrue(header.waitForAbsence(timeout: 10), "Words nothing holds leave it out\n\(app.debugDescription)")
        search.typeText(XCUIKeyboardKey.delete.rawValue)
        XCTAssertTrue(header.waitForPresence(timeout: 10), "The message's own words keep it\n\(app.debugDescription)")
        tapOnPhone(app.buttons["close-task-search"])
        XCTAssertTrue(search.waitForAbsence(timeout: 10), app.debugDescription)

        // A regular window on its side lists Tasks in the sidebar, whose own picker stands over the switch.
        // Each turn waits on what only the new layout shows: the top bar's buttons keep their place through a turn, and
        // the window holds the emptied stage's moving crew.
        if phoneTurnedLayout(app) == .wide {
            let sidebar = phoneSidebar(app), turned = sidebar.segmentedControls["tasks-show"]
            turnPhone(to: .landscapeLeft, in: app, moving: turned)
            XCTAssertEqual(phoneShownLayout(app), .wide, "Turned, the app shows the layout read before the turn")
            XCTAssertTrue(sidebar.waitForPresence(timeout: 10), app.debugDescription)
            XCTAssertTrue(turned.waitForPresence(timeout: 10), app.debugDescription)
            tapOnPhone(turned.buttons["Your asks"])
            XCTAssertTrue(header.waitForPresence(timeout: 20), app.debugDescription)
            XCTAssertLessThanOrEqual(sidebar.segmentedControls["sidebar-picker"].frame.maxY, turned.frame.minY, "The switch sits under the sidebar's picker")
            try await appearances("tasks-asks-wide", showing: list)
            turnPhone(to: .portrait, in: app, moving: app.buttons["tab-home"])
            XCTAssertTrue(sidebar.waitForAbsence(timeout: 10), app.debugDescription)
            tab("Tasks")
            XCTAssertTrue(show.waitForPresence(timeout: 10), app.debugDescription)
            tapOnPhone(show.buttons["Your asks"])
        }

        let moving = app.buttons["ask-task-\(try id("counted"))"]
        XCTAssertTrue(moving.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(moving)
        let title = app.staticTexts["task-record-title"]
        XCTAssertTrue(title.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertEqual(title.label, "Map the harbour lights")
        tapOnPhone(app.buttons["close-record"])
        XCTAssertTrue(title.waitForAbsence(timeout: 10), app.debugDescription)
        tapOnPhone(show.buttons["Tasks"])
        try await bringThePlanForward()
    }

    /// INF-20467's plan: a card away for its critique comes forward only on the computer's word. Its row in the record
    /// shows that working at the tap and a refusal ends it with its words, as out of reach does; Show the card from the task's row shows working,
    /// moves nothing while the computer holds it, and then Home shows the card.
    private func bringThePlanForward() async throws {
        let away = try await home("tasks-rest-away-plan")
        let card = try XCTUnwrap(away["card"] as? String), title = try XCTUnwrap(away["title"] as? String)
        let row = app.buttons["task-\(try XCTUnwrap(away["id"] as? String))"]
        XCTAssertTrue(row.waitForPresence(timeout: 20), app.debugDescription)
        revealForProbe(row, in: app.scrollViews["tasks-list"])
        row.press(forDuration: 3)
        let record = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Open record")).firstMatch
        XCTAssertTrue(record.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(record)
        let cards = app.buttons["record-tab-cards"]
        XCTAssertTrue(cards.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(cards)
        let held = app.buttons["record-card-\(card)"], refusal = "This card is still away."
        XCTAssertTrue(held.waitForPresence(timeout: 10), app.debugDescription)
        try await whileHeld("inf:cards:show", refusedWith: refusal, press: { tapOnPhone(held) }, shows: {
            waitUntilWorking(held, "The card's row shows it is being brought forward")
            XCTAssertTrue(app.buttons["close-record"].exists, "The record stays until the computer answers")
            picture("record-card-bringing")
        })
        XCTAssertTrue(app.staticTexts[refusal].waitForPresence(timeout: 5), app.debugDescription)
        XCTAssertTrue(app.buttons["close-record"].exists, "A refused card leaves the record open")
        // The captain's answer for a drop: "Refuse it at the press, with words. Nothing lands late." The row stays pressable.
        _ = try await home("offline")
        offline(app.buttons["show-card"], app.debugDescription)
        tapOnPhone(held)
        XCTAssertTrue(app.staticTexts["Test Mac mini is out of reach. Nothing will be sent later."].waitForPresence(timeout: 5), app.debugDescription)
        XCTAssertTrue(app.buttons["close-record"].exists, "A card refused out of reach leaves the record open")
        picture("record-card-out-of-reach")
        _ = try await home("online")
        offline(app.buttons["show-card"], enabled: true, app.debugDescription)
        tapOnPhone(app.buttons["close-record"])
        XCTAssertTrue(held.waitForAbsence(timeout: 10), app.debugDescription)
        XCTAssertTrue(row.exists, "Back in reach, the press made out of reach brings nothing forward")
        try await whileHeld("inf:task:run", press: { tapOnPhone(row) }, shows: {
            waitUntilWorking(row, "The task's row shows its card is being brought")
            XCTAssertFalse(cardHeading(title).exists, "No card shows before the computer answers")
            picture("task-row-working")
        })
        XCTAssertTrue(cardHeading(title).waitForPresence(timeout: 20), app.debugDescription)
    }
}

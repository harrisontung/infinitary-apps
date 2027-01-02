import XCTest

/// The subscriptions and subscriptions-manage parts (scripts/phone-test-plan.ts): their tests and the steps only they take.
extension PhoneJourney {
    /// INF-24981: with no computer window open, a person connects their computer's first subscription from the phone.
    /// Data: a test home with no subscription, whose providers are stand-ins (tests/helpers/phoneSignIns.ts); nobody
    /// signs in to anything real.
    /// Completion: Home leads with the first choices and its message box takes nothing; the phone's own question backed
    /// out of sends nothing; a code that ran out, a refusal, a cancel and a computer out of reach each say what happened
    /// and leave a way on; the computer's one account is the one connected.
    func testSubscriptionsFromThePhone() async throws {
        try await launchFresh()
        try await join()
        _ = try await home("empty-cards")
        XCTAssertTrue(signInPart("connect-title").waitForPresence(timeout: 20), app.debugDescription)
        settingsShows(signInPart("connect-title"), "Connect a subscription to begin")
        settingsShows(signInPart("connect-line"), "Your first mate on Test Mac mini needs one to answer you.")
        let box = app.textFields["message-box"]
        XCTAssertEqual(box.placeholderValue, "Connect a subscription first")
        XCTAssertFalse(box.isEnabled, "The box takes nothing before there is a subscription to answer")
        for provider in ["openai-codex", "anthropic-claude", "xai"] { XCTAssertTrue(choice(provider).exists, provider) }
        try await appearances("subscriptions-home", showing: signInPart("connect-title"))

        // The phone's own question, backed out of: the computer is asked nothing.
        tapOnPhone(choice("openai-codex"), repeatDiscarded: false)
        let cancel = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Cancel"].firstMatch
        XCTAssertTrue(cancel.waitForPresence(timeout: 20), app.debugDescription)
        tapOnPhone(cancel, repeatDiscarded: false)
        signInSays("problem", "Not confirmed. Nothing was changed.")
        let unasked = try await signIns().asked
        XCTAssertEqual(unasked, [])
        picture("subscriptions-not-confirmed")
        closeSteps()

        _ = try await home("biometry-enroll")
        try await firstSubscription()
    }

    /// INF-24981: the same person adds more subscriptions from Settings, renames, pauses and removes them, and signs in
    /// again. Data: the same test home, with Codex connected on it through its stand-in provider.
    /// Completion: Claude's install comes first and a Mac nobody is logged in to says so; the computer's accounts are
    /// what each step says; a lapsed account's card opens that account's sign-in and offers the other; a computer without
    /// this change is named as the one to update.
    func testManageSubscriptionsFromThePhone() async throws {
        try await launchFresh()
        try await join()
        _ = try await home("empty-cards")
        _ = try await home("biometry-enroll")
        _ = try await home("sign-ins-codex")
        try await claudeAndKeys()
        try await manageAccounts()
        try await lapsedAccount()

        _ = try await home("subscriptions-older-home")
        openIntelligence()
        XCTAssertTrue(app.buttons["intelligence-add"].waitForAbsence(timeout: 40), "An older computer takes no sign-in from here")
        settingsShows(settingsPart("intelligence-foot"), "Update Infinitary on Test Mac mini to make changes.")
        picture("subscriptions-older-computer")
    }

    /// A code that runs out, one the provider refuses, one left with Cancel, then the first subscription itself, whose
    /// computer goes out of reach while the code is up.
    private func firstSubscription() async throws {
        _ = try await home("sign-ins-short-code")
        tapOnPhone(choice("xai"), repeatDiscarded: false)
        try await confirmWithFace(first: true)
        settingsShows(signInPart("sign-in-code"), "WXYZ-7731")
        signInSays("problem", "The code expired.")
        XCTAssertEqual(signInButton("retry").label, "Get a new code")
        picture("subscriptions-code-expired")

        // The page its code is typed on opens in the app, with the code copied. Nothing answers at this one.
        _ = try await home("sign-ins-local-page")
        pressStep("retry")
        try await confirmWithFace()
        settingsShows(signInPart("sign-in-code"), "WXYZ-7731")
        pressStep("copy-open")
        // The system's page names its button by id; the steps' own button under it only shares the label.
        let leave = app.buttons.matching(NSPredicate(format: "identifier == 'Close'")).firstMatch
        XCTAssertTrue(leave.waitForPresence(timeout: 20), app.debugDescription)
        tapOnPhone(leave, repeatDiscarded: false)
        XCTAssertTrue(leave.waitForAbsence(timeout: 10), app.debugDescription)
        _ = try await home("sign-ins-refuse")
        XCTAssertTrue(signInPart("sign-in-problem").waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertFalse(signInPart("sign-in-code").exists, "A refused code is gone")
        closeSteps()

        tapOnPhone(choice("openai-codex"), repeatDiscarded: false)
        try await confirmWithFace()
        settingsShows(signInPart("sign-in-code"), "PHNE-4821")
        pressStep("cancel")
        XCTAssertTrue(signInPart("sign-in-code").waitForAbsence(timeout: 20), app.debugDescription)
        _ = try await home("sign-ins-approve")
        let left = try await readPhoneUntil(20, read: { try await signIns() }, until: { $0.asked.last == "inf:auth:cancel" })
        XCTAssertEqual(left.asked.last, "inf:auth:cancel")
        XCTAssertEqual(left.accounts.count, 0, "A sign-in left with Cancel adds nothing")
        closeSteps()

        tapOnPhone(choice("openai-codex"), repeatDiscarded: false)
        try await confirmWithFace()
        settingsShows(signInPart("sign-in-code"), "PHNE-4821")
        signInSays("waiting", "Waiting for openai.com")
        signInSays("foot", "Test Mac mini finishes the sign-in and keeps it. This phone keeps nothing.")
        try await appearances("subscriptions-code", showing: signInPart("sign-in-code"))
        _ = try await home("offline")
        XCTAssertTrue(signInPart("sign-in-code").waitForAbsence(timeout: 40), app.debugDescription)
        settingsShows(signInPart("sign-in-line-0"), "Test Mac mini is out of reach.")
        picture("subscriptions-out-of-reach")
        // Approved while the phone is away: the computer finishes, and the phone reads how it ended.
        _ = try await home("sign-ins-approve")
        _ = try await home("online")
        settingsShows(signInPart("sign-in-title"), "is connected on Test Mac mini.")
        picture("subscriptions-connected")
        pressStep("done")
        XCTAssertTrue(signInPart("connect-home").waitForAbsence(timeout: 20), app.debugDescription)
        XCTAssertEqual(waitForPhonePredicate(NSPredicate { _, _ in self.app.textFields["message-box"].isEnabled }, object: nil, timeout: 20),
                       .completed, "The box takes a message once there is a subscription to answer")
        let first = try await signIns()
        XCTAssertEqual(first.accounts.map { $0["providerId"] as? String }, ["openai-codex"])
        XCTAssertEqual(first.asked.filter { $0 == "inf:accounts:add" }.count, 4, "Each add had its own yes: \(first.asked)")
    }

    /// From Settings, Intelligence: Antigravity's missing program, Claude's client installed, a Mac nobody is logged in
    /// to and the code its page shows, then a typed key.
    private func claudeAndKeys() async throws {
        openIntelligence()
        addAnother("google-antigravity")
        XCTAssertTrue(signInPart("sign-in-command").waitForPresence(timeout: 20), app.debugDescription)
        settingsShows(signInPart("sign-in-line-0"), "Test Mac mini")
        picture("subscriptions-antigravity")
        closeSteps()

        addAnother("anthropic-claude")
        settingsShows(signInPart("sign-in-line-0"), "Test Mac mini needs Claude Code before you can sign in to Claude.")
        picture("subscriptions-claude-install")
        _ = try await home("sign-ins-nobody-logged-in")
        pressStep("install")
        XCTAssertTrue(signInButton("go").waitForPresence(timeout: 60), app.debugDescription)
        pressStep("go")
        try await confirmWithFace(first: true)
        signInSays("problem", "Nobody is logged in to that Mac, so macOS keeps its keychain locked.")
        XCTAssertTrue(signInButton("another").exists, app.debugDescription)
        try await appearances("subscriptions-claude-locked", showing: signInPart("sign-in-problem"))

        _ = try await home("sign-ins-logged-in")
        pressStep("retry")
        try await confirmWithFace()
        XCTAssertTrue(signInPart("sign-in-field").waitForPresence(timeout: 30), app.debugDescription)
        XCTAssertTrue(signInButton("open").exists, app.debugDescription)
        try await appearances("subscriptions-claude-code", showing: signInPart("sign-in-field"))
        enterStep("phone-claude-code#state", secret: false)
        settingsShows(signInPart("sign-in-title"), "is connected on Test Mac mini.")
        pressStep("done")

        addAnother("openrouter")
        try await confirmWithFace()
        let key = app.secureTextFields["sign-in-field"]
        XCTAssertTrue(key.waitForPresence(timeout: 20), app.debugDescription)
        picture("subscriptions-key")
        enterStep("invented-phone-key", secret: true)
        settingsShows(signInPart("sign-in-title"), "is connected on Test Mac mini.")
        pressStep("done")
        let saved = try await home("phone-files-typed")
        XCTAssertEqual(saved["files"] as? [String], [], "The phone saves nothing typed into a sign-in")
        let accounts = try await signIns().accounts
        XCTAssertEqual(accounts.map { $0["providerId"] as? String }, ["openai-codex", "anthropic-claude", "openrouter"])
    }

    /// Rename, Pause, Resume and Disconnect, each pressed on the phone and read back from the computer.
    private func manageAccounts() async throws {
        try await openAccount("openrouter")
        picture("subscriptions-manage")
        pressStep("rename")
        let name = app.textFields["sign-in-field"]
        XCTAssertTrue(name.waitForPresence(timeout: 20), app.debugDescription)
        focusForPhoneTyping(name, in: app)
        name.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 40) + "Side project")
        tapOnPhone(app.buttons["sign-in-send"], repeatDiscarded: false)
        settingsShows(signInPart("sign-in-title"), "Side project")
        pressStep("pause")
        XCTAssertTrue(signInButton("resume").waitForPresence(timeout: 20), app.debugDescription)
        var kept = try await account("openrouter")
        XCTAssertEqual(kept?["label"] as? String, "Side project")
        XCTAssertEqual(kept?["enabled"] as? Bool, false)
        pressStep("resume")
        XCTAssertTrue(signInButton("pause").waitForPresence(timeout: 20), app.debugDescription)
        kept = try await account("openrouter")
        XCTAssertEqual(kept?["enabled"] as? Bool, true)
        closeSteps()
        if UIDevice.current.userInterfaceIdiom == .pad { try await manageByKeyboard() }

        try await openAccount("anthropic-claude")
        pressStep("remove")
        XCTAssertTrue(signInButton("remove-yes").waitForPresence(timeout: 20), app.debugDescription)
        picture("subscriptions-remove")
        pressStep("remove-yes")
        try await confirmWithFace()
        XCTAssertTrue(signInPart("sign-in-title").waitForAbsence(timeout: 20), app.debugDescription)
        let removed = try await account("anthropic-claude")
        XCTAssertNil(removed, "Disconnected on the computer")
        tapOnPhone(app.buttons["close-phone-settings"], repeatDiscarded: false)
        XCTAssertTrue(app.buttons["close-phone-settings"].waitForAbsence(timeout: 10), app.debugDescription)
    }

    /// The same rows and steps from an iPad's keyboard alone: the arrows reach each, the step's own field included.
    private func manageByKeyboard() async throws {
        let held = try await account("openrouter")
        let id = try XCTUnwrap(held?["id"] as? String)
        arrowTo(NSPredicate(format: "identifier BEGINSWITH 'phone-settings-ring-account-' AND identifier ENDSWITH %@", id), "the account")
        app.typeKey("\n", modifierFlags: [])
        XCTAssertTrue(signInButton("pause").waitForPresence(timeout: 20), app.debugDescription)
        pressByKeyboard("pause")
        XCTAssertTrue(signInButton("resume").waitForPresence(timeout: 20), app.debugDescription)
        picture("subscriptions-keyboard")
        var kept = try await account("openrouter")
        XCTAssertEqual(kept?["enabled"] as? Bool, false)
        pressByKeyboard("resume")
        XCTAssertTrue(signInButton("pause").waitForPresence(timeout: 20), app.debugDescription)
        pressByKeyboard("rename")
        XCTAssertTrue(app.textFields["sign-in-field"].waitForPresence(timeout: 20), app.debugDescription)
        pressByKeyboard("field")
        app.typeKey(XCUIKeyboardKey.rightArrow.rawValue, modifierFlags: .command)
        app.typeKey("s", modifierFlags: [])
        app.typeKey("\n", modifierFlags: [])
        settingsShows(signInPart("sign-in-title"), "Side projects")
        kept = try await account("openrouter")
        XCTAssertEqual(kept?["label"] as? String, "Side projects")
        XCTAssertEqual(kept?["enabled"] as? Bool, true)
        try await pressKeyThroughHome("escape")
        XCTAssertTrue(app.buttons["sign-in-close"].waitForAbsence(timeout: 10), app.debugDescription)

        try await openAccount("openrouter")
        pressByKeyboard("rename")
        XCTAssertTrue(app.textFields["sign-in-field"].waitForPresence(timeout: 20), app.debugDescription)
        pressByKeyboard("field")
        app.typeKey("x", modifierFlags: [])
        try await pressKeyThroughHome("escape")
        XCTAssertTrue(app.buttons["sign-in-close"].waitForAbsence(timeout: 10), app.debugDescription)
        kept = try await account("openrouter")
        XCTAssertEqual(kept?["label"] as? String, "Side projects", "What was typed is dropped")
    }

    private func pressByKeyboard(_ stop: String) {
        arrowTo(NSPredicate(format: "identifier == %@", "phone-settings-ring-\(stop)"), stop)
        app.typeKey("\n", modifierFlags: [])
    }

    private func arrowTo(_ ring: NSPredicate, _ stop: String) {
        let drawn = app.descendants(matching: .any).matching(ring).firstMatch
        for _ in 0..<12 {
            app.typeKey(XCUIKeyboardKey.downArrow.rawValue, modifierFlags: [])
            if drawn.waitForPresence(timeout: 1) { return }
        }
        XCTFail("The arrows never reached \(stop)\n\(app.debugDescription)")
    }

    /// The first mate's own card about a lapsed sign-in: Sign in opens that account's steps, and Move offers the other.
    private func lapsedAccount() async throws {
        let lapsed = try await home("sign-ins-lapse")
        let account = try XCTUnwrap(lapsed["account"] as? String)
        let signIn = app.buttons["card-action-sign-in"]
        waitForShownBodyRevealed()
        reveal(signIn)
        waitUntilEnabled(signIn)
        XCTAssertTrue(app.buttons["card-action-move-flagship"].exists, app.debugDescription)
        picture("subscriptions-lapsed-card")
        let before = try await signIns().asked.count
        tapOnPhone(signIn, repeatDiscarded: false)
        try await confirmWithFace()
        settingsShows(signInPart("sign-in-code"), "PHNE-4821")
        let asked = try await signIns().asked
        XCTAssertEqual(Array(asked.dropFirst(before)), ["inf:accounts:sign-in"], "It renews \(account), and adds none")
        _ = try await home("sign-ins-approve")
        settingsShows(signInPart("sign-in-title"), "is connected on Test Mac mini.")
        pressStep("done")
    }

    // MARK: Reading and pressing the steps

    private func signInPart(_ id: String) -> XCUIElement { settingsPart(id) }
    private func signInButton(_ id: String) -> XCUIElement { app.buttons["sign-in-\(id)"] }
    private func choice(_ provider: String) -> XCUIElement { app.buttons["sign-in-choice-provider:\(provider)"].firstMatch }

    private func signInSays(_ part: String, _ words: String) {
        XCTAssertTrue(signInPart("sign-in-\(part)").waitForPresence(timeout: 30), app.debugDescription)
        settingsShows(signInPart("sign-in-\(part)"), words)
    }

    private func pressStep(_ id: String) {
        let button = signInButton(id)
        waitUntilEnabled(button)
        waitForSteadyTarget(button)
        tapOnPhone(button, repeatDiscarded: false)
    }

    private func enterStep(_ words: String, secret: Bool) {
        let field = secret ? app.secureTextFields["sign-in-field"] : app.textFields["sign-in-field"]
        focusForPhoneTyping(field, in: app)
        field.typeText(words)
        let send = app.buttons["sign-in-send"]
        waitUntilEnabled(send)
        tapOnPhone(send, repeatDiscarded: false)
    }

    private func closeSteps() {
        let close = app.buttons["sign-in-close"]
        tapOnPhone(close, repeatDiscarded: false)
        XCTAssertTrue(close.waitForAbsence(timeout: 10), app.debugDescription)
    }

    /// The person's own yes: the simulator's Face ID, whose first use here asks the system's own question first.
    private func confirmWithFace(first: Bool = false) async throws {
        if first {
            let permitted = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons["OK"]
            if permitted.waitForPresence(timeout: 5) { tapOnPhone(permitted, repeatDiscarded: false) }
        }
        let before = try await signIns().asked.count
        _ = try await home("face-in-view")
        let asked = try await readPhoneUntil(30, read: { try await signIns().asked.count }, until: { $0 > before })
        _ = try await home("face-away")
        XCTAssertGreaterThan(asked, before, "The computer never heard the request the person confirmed\n\(app.debugDescription)")
    }

    private func openIntelligence() {
        tapOnPhone(app.buttons["phone-settings"], repeatDiscarded: false)
        let row = app.buttons["phone-settings-intelligence"]
        XCTAssertTrue(row.waitForPresence(timeout: 20), app.debugDescription)
        waitForSteadyTarget(row)
        tapOnPhone(row, repeatDiscarded: false)
        XCTAssertTrue(app.staticTexts["intelligence-summary"].waitForPresence(timeout: 20), app.debugDescription)
    }

    private func addAnother(_ provider: String) {
        let add = app.buttons["intelligence-add"]
        XCTAssertTrue(add.waitForPresence(timeout: 20), app.debugDescription)
        waitForSteadyTarget(add)
        tapOnPhone(add, repeatDiscarded: false)
        XCTAssertTrue(signInPart("sign-in-title").waitForPresence(timeout: 20), app.debugDescription)
        let more = app.buttons["sign-in-choice-more"]
        if !choice(provider).exists, more.exists { waitForSteadyTarget(more); tapOnPhone(more, repeatDiscarded: false) }
        XCTAssertTrue(choice(provider).waitForPresence(timeout: 10), app.debugDescription)
        for _ in 0..<4 where !choice(provider).isHittable { app.swipeUp(velocity: .slow) }
        waitForSteadyTarget(choice(provider))
        tapOnPhone(choice(provider), repeatDiscarded: false)
    }

    private func openAccount(_ provider: String) async throws {
        let held = try await account(provider)
        let id = try XCTUnwrap(held?["id"] as? String)
        let row = settingsPart("intelligence-account-\(id)")
        XCTAssertTrue(row.waitForPresence(timeout: 20), app.debugDescription)
        waitForSteadyTarget(row)
        tapOnPhone(row, repeatDiscarded: false)
        XCTAssertTrue(signInButton("remove").waitForPresence(timeout: 20), app.debugDescription)
    }

    private func signIns() async throws -> (asked: [String], accounts: [[String: Any]]) {
        let state = try await home("sign-ins-state", method: "GET")
        return (state["asked"] as? [String] ?? [], state["accounts"] as? [[String: Any]] ?? [])
    }

    private func account(_ provider: String) async throws -> [String: Any]? {
        try await signIns().accounts.first { $0["providerId"] as? String == provider }
    }
}

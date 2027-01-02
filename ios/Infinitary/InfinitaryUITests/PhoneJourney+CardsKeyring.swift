import XCTest

/// The cards-keyring part (scripts/phone-test-plan.ts): its test and the steps only it takes.
extension PhoneJourney {
    /// Someone whose only controller is a phone (docs/secrets.md, "From a phone"). Result: a server with no screen
    /// and no secret store shows the line that installs one, and once it ran, Check again says the keyring is not set up
    /// and takes a new password typed twice, only after the phone's
    /// own confirmation; once that keyring is locked, an ask to keep a secret takes its password in place of the secret,
    /// a wrong one says so and changes nothing, and the right one brings the secret's own field back. After Infinitary restarts
    /// there with the keyring locked, the notice under the message box unlocks it and goes.
    /// Data: the real Secrets controller over a keyring (tests/helpers/phoneKeyring.ts) and invented passwords.
    /// Completion: the secret is kept, the page shows its approvals switch, and no file or card holds a password.
    func testKeyringPasswordFromPhone() async throws {
        try await launchJoined()
        let start = try await home("keyring-state", method: "GET")
        let made = try XCTUnwrap(start["made"] as? String), wrong = try XCTUnwrap(start["wrong"] as? String)
        XCTAssertEqual(start["missing"] as? Bool, false, "\(start)")

        // No store yet: the page shows its install line, and reads the store again once the line ran there.
        openKeyringPage()
        let state = app.staticTexts["keyring-state"], said = app.staticTexts["keyring-said"]
        XCTAssertTrue(state.waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertEqual(state.label, "Test Mac mini has no secret store. Install GNOME Keyring there with this line:")
        let line = app.staticTexts["keyring-install"].label
        picture("0-keyring-no-store")
        let installed = try await home("keyring-install", budget: 300)
        XCTAssertEqual(installed["ran"] as? String, line, "\(installed)")
        XCTAssertEqual(installed["missing"] as? Bool, true, "\(installed)")
        let again = app.buttons["keyring-check-again"]
        waitUntilHittable(again); tapOnPhone(again)
        let unmade = NSPredicate(format: "label == %@", "The keyring on Test Mac mini is not set up yet. Secrets keeps its key there.")
        XCTAssertEqual(waitForPhonePredicate(unmade, object: state, timeout: 20), .completed, app.debugDescription)
        XCTAssertFalse(again.exists, app.debugDescription)

        // Making it: two that differ send nothing, and neither does a confirmation the person backs out of.
        picture("1-keyring-not-set-up")
        typeKeyring(made, again: wrong)
        XCTAssertTrue(said.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertEqual(said.label, "The two passwords differ.")
        typeKeyring(made, again: made)
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let cancel = springboard.buttons["Cancel"].firstMatch
        XCTAssertTrue(cancel.waitForPresence(timeout: 20), springboard.debugDescription)
        tapOnPhone(cancel, repeatDiscarded: false)
        try await says("Not confirmed. No password was sent.")
        let unsent = try await home("keyring-state", method: "GET")
        XCTAssertEqual(unsent["missing"] as? Bool, true, "\(unsent)")
        _ = try await home("biometry-enroll")
        typeKeyring(made, again: made)
        // The system's own question the first time Face ID is used here.
        let permitted = springboard.alerts.buttons["OK"]
        if permitted.waitForPresence(timeout: 5) { tapOnPhone(permitted, repeatDiscarded: false) }
        _ = try await home("face-in-view")
        let open = NSPredicate(format: "label BEGINSWITH %@", "The keyring on Test Mac mini is open.")
        XCTAssertEqual(waitForPhonePredicate(open, object: state, timeout: 20), .completed, app.debugDescription)
        _ = try await home("face-away")
        XCTAssertFalse(app.secureTextFields["keyring-password"].exists, app.debugDescription)
        picture("2-keyring-made")
        closeKeyringPage()

        // Locked again, the ask takes the keyring's password where its secret's field would stand.
        let locked = try await home("keyring-lock")
        XCTAssertEqual(locked["locked"] as? Bool, true, "\(locked)")
        let asked = try await home("secrets-ask-keep")
        let title = try XCTUnwrap(asked["title"] as? String)
        showCard(title)
        waitForShownBodyRevealed()
        XCTAssertTrue(app.secureTextFields["keyring-password"].waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertFalse(app.secureTextFields["secret-ask-s1"].exists, app.debugDescription)
        XCTAssertFalse(app.buttons["Save secret"].exists, app.debugDescription)
        picture("3-keyring-on-card")
        typeKeyring(wrong, onCard: true)
        _ = try await home("face-in-view")
        try await says("That password did not unlock the keyring on Test Mac mini. Check it and try again.")
        _ = try await home("face-away")
        let still = try await home("keyring-state", method: "GET")
        XCTAssertEqual(still["locked"] as? Bool, true, "\(still)")
        picture("4-keyring-wrong")
        typeKeyring(made, onCard: true)
        _ = try await home("face-in-view")
        let field = app.secureTextFields["secret-ask-s1"]
        XCTAssertTrue(field.waitForPresence(timeout: 20), app.debugDescription)
        _ = try await home("face-away")
        waitForShownBodyRevealed()
        reveal(field); tapOnPhone(field)
        field.typeText("sk_test_invented_phone_value\n")
        XCTAssertTrue(cardHeading(title).waitForAbsence(timeout: 20), app.debugDescription)
        let kept = try await home("secrets-kept", method: "GET")
        XCTAssertEqual((kept["entries"] as? [Any])?.count, 1, "\(kept)")

        openKeyringPage()
        XCTAssertTrue(app.switches["approval-switch"].waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertFalse(state.exists, app.debugDescription)
        closeKeyringPage()

        // Infinitary starts again there with the keyring locked: the notice under the message box unlocks it, then goes.
        let restarted = try await home("keyring-restart", budget: 150)
        XCTAssertEqual(restarted["locked"] as? Bool, true, "\(restarted)")
        let notice = app.staticTexts["keyring-notice"]
        XCTAssertTrue(notice.waitForPresence(timeout: 60), app.debugDescription)
        XCTAssertEqual(notice.label, "The keyring on Test Mac mini is locked. Secrets and sign-ins kept there wait until it is unlocked.")
        picture("5-keyring-notice")
        tapOnPhone(app.buttons["keyring-notice-unlock"], repeatDiscarded: false)
        XCTAssertTrue(app.secureTextFields["keyring-password"].waitForPresence(timeout: 10), app.debugDescription)
        picture("6-keyring-notice-sheet")
        typeKeyring(made)
        _ = try await home("face-in-view")
        XCTAssertTrue(notice.waitForAbsence(timeout: 20), app.debugDescription)
        _ = try await home("face-away")
        XCTAssertFalse(app.secureTextFields["keyring-password"].exists, app.debugDescription)
        let unlocked = try await home("keyring-state", method: "GET")
        XCTAssertEqual(unlocked["locked"] as? Bool, false, "\(unlocked)")
        let nowhere = try await home("keyring-kept-nowhere", method: "GET")
        XCTAssertEqual(nowhere["holding"] as? Int, 0, "\(nowhere)")
    }

    /// Types the password, twice where it makes a keyring, and sends it with the keyboard's return.
    private func typeKeyring(_ password: String, again: String? = nil, onCard: Bool = false) {
        let first = app.secureTextFields["keyring-password"]
        XCTAssertTrue(first.waitForPresence(timeout: 20), app.debugDescription)
        // `reveal` scrolls the card, which stands behind Settings and the notice's sheet.
        if onCard { reveal(first) } else { waitUntilHittable(first) }
        tapOnPhone(first)
        first.typeText(password + "\n")
        if let again { app.secureTextFields["keyring-again"].typeText(again + "\n") }
    }

    private func says(_ words: String) async throws {
        let said = app.staticTexts["keyring-said"]
        XCTAssertEqual(waitForPhonePredicate(NSPredicate(format: "label == %@", words), object: said, timeout: 20), .completed, app.debugDescription)
    }

    private func openKeyringPage() {
        tapOnPhone(app.buttons["phone-settings"], repeatDiscarded: false)
        showThisPhoneSide()
        let approvals = app.buttons["phone-settings-approvals"]
        XCTAssertTrue(approvals.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(approvals, repeatDiscarded: false)
    }

    private func closeKeyringPage() {
        let close = app.buttons["close-phone-settings"]
        tapOnPhone(close, repeatDiscarded: false)
        XCTAssertTrue(close.waitForAbsence(timeout: 10))
    }
}

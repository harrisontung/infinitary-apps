import Foundation
import Testing
@testable import InfinitaryKit

/// The keyring password typed on the phone (docs/secrets.md, "From a phone"). The rule: the phone sends the keyring
/// password only after its owner confirmed that one request. The home stand-in answers as the home's
/// SecretsSettings.approvals and openKeyring do (src/core/secrets/settings.ts).
@MainActor struct PhoneKeyringTests {
    @MainActor final class Home: SecretsHome {
        let computerName = "Harbor server"
        var homeTakesKeyring = true
        let useCards: [String] = []
        var availability = "locked"
        var store: [String: Any]?
        var answer = "unlocked"
        var outOfReach = false
        /// What reached the home and what the person was asked, in order.
        var events: [String] = []
        var sent: [[String: Any]] = []

        func request<T: Decodable & Sendable>(_ channel: PhoneRequest, args: [Any], as: T.Type) async throws -> T {
            if outOfReach { throw PhoneError.unavailable }
            let input = try #require(args.first as? [String: Any])
            if channel == .secretKeyring {
                events.append("send"); sent.append(input)
                return try JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: ["answer": answer]))
            }
            var reading: [String: Any] = ["availability": availability, "home": NSNull(), "device": NSNull(), "offered": false, "waiting": [Any]()]
            if let store { reading["store"] = store }
            return try JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: reading))
        }
    }

    static func secrets(_ home: Home) async -> PhoneSecrets {
        let secrets = PhoneSecretsTests.secrets(home, ApprovalStorageTests.Keychain())
        await secrets.read()
        return secrets
    }

    /// Every reading of the store, with and without a password taken, every shape of the typed pair, and every answer to
    /// the phone's question.
    @Test func aPasswordIsSentOnlyAfterItsOwnerConfirmedThatRequest() async throws {
        let answers: [(PhoneBrowserGate.Answer, String)] = [(.yes, "yes"), (.no, "no"), (.noLock, "noLock")]
        var cases = 0, sends = 0
        for state in ["checking", "locked", "no-keyring", "no-store", "unanswered", "empty", "a-later-state"] {
            for takes in [true, false] {
                for (password, again) in [("", ""), ("", "b"), ("a", ""), ("a", "a"), ("a", "b")] {
                    for (answer, name) in answers {
                        let home = Home()
                        home.store = ["state": state, "takesPassword": takes]
                        let secrets = await Self.secrets(home)
                        var reasons: [String] = []
                        let gate = PhoneKeyringGate { home.events.append("ask"); reasons.append($0); return answer }
                        let said = await secrets.openKeyring(password, again: again, gate: gate)
                        let makes = state == "no-keyring"
                        let asks = takes && (state == "locked" || (makes && password == again)) && !password.isEmpty
                        let expected = !asks ? [] : name == "yes" ? ["ask", "send"] : ["ask"]
                        let row = "\(state) takes=\(takes) '\(password)' '\(again)' \(name)"
                        #expect(home.events == expected, "\(row)")
                        if asks {
                            #expect(reasons == [makes ? "Make a keyring on Harbor server" : "Unlock the keyring on Harbor server"], "\(row)")
                        }
                        if expected.count == 2 {
                            #expect(home.sent.first?["value"] as? String == password && home.sent.first?["create"] as? Bool == makes, "\(row)")
                            #expect(said == nil, "\(row)")
                            sends += 1
                        } else if asks {
                            #expect(said != nil, "\(row)")
                        }
                        cases += 1
                    }
                }
            }
        }
        #expect(cases == 210)
        // Three typed pairs unlock a locked keyring; one makes a missing one.
        #expect(sends == 4)
    }

    @Test func eachAnswerIsSaid() async throws {
        let home = Home()
        home.store = ["state": "locked", "takesPassword": true]
        let secrets = await Self.secrets(home)
        let yes = PhoneKeyringGate { _ in .yes }
        for (answer, words) in [("wrong", "That password did not unlock the keyring on Harbor server. Check it and try again."),
                                ("changed", "The keyring on Harbor server changed. Check what it needs now and try again."),
                                ("a-later-answer", "The keyring on Harbor server did not answer. Try again.")] {
            home.answer = answer
            #expect(await secrets.openKeyring("typed", again: "", gate: yes) == words)
        }
    }

    /// The connection drops before the password's answer: the page stays, with what it last read, to say so.
    @Test func aSendThatNeverArrivedKeepsThePage() async throws {
        let home = Home()
        home.store = ["state": "locked", "takesPassword": true]
        let secrets = await Self.secrets(home)
        home.outOfReach = true
        #expect(await secrets.openKeyring("typed", again: "", gate: PhoneKeyringGate { _ in .yes }) != nil)
        #expect(secrets.showsApprovals && secrets.store?.state == "locked")
    }

    /// The page shows wherever the store needs something, and an older computer whose storage is locked names the update.
    @Test func thePageShowsWhatTheComputerNeeds() async throws {
        let home = Home()
        home.availability = "uninitialized"
        home.store = ["state": "no-store", "takesPassword": false, "install": "sudo apt install gnome-keyring", "installRestarts": true]
        let secrets = await Self.secrets(home)
        #expect(secrets.showsApprovals && !secrets.homeNeedsUpdate)
        #expect(secrets.store?.install == "sudo apt install gnome-keyring")
        #expect(secrets.store?.words("Harbor server") == "Harbor server has no secret store. Install GNOME Keyring there with this line:")

        home.store = nil; home.availability = "locked"; home.homeTakesKeyring = false
        await secrets.read()
        #expect(secrets.homeNeedsUpdate && secrets.showsApprovals)
        // A computer whose TPM keeps the key reads available with nothing asked.
        home.availability = "available"
        await secrets.read()
        #expect(!secrets.homeNeedsUpdate && secrets.store == nil && secrets.standing != .unavailable)
    }

    /// Each reading the phone takes no password for says what has to change there, and offers Check again while something
    /// does. An ask's card loses its own button only where the form takes the password.
    @Test func aStoreThatTakesNoPasswordSaysWhy() async throws {
        let screen = "Only the screen of Harbor server opens its secret store."
        let card = try PhoneSecretAskTests.card()
        let button = PhoneJSON.object(["default": .bool(true)]), decline = PhoneJSON.object(["declines": .bool(true)])
        for (state, takes, words, again) in [
            ("locked", false, screen, true), ("no-keyring", false, screen, true), ("locked", true, nil, false), ("no-keyring", true, nil, false),
            ("restart", false, "Secrets stopped because it could not confirm a save. Restart Infinitary on Harbor server to use your secrets again.", true),
            ("no-store", false, nil, true), ("unanswered", false, nil, true), ("empty", false, nil, false),
        ] as [(String, Bool, String?, Bool)] {
            let home = Home()
            home.store = ["state": state, "takesPassword": takes, "install": "sudo apt install gnome-keyring"]
            let secrets = await Self.secrets(home)
            let store = try #require(secrets.store)
            let said = store.words("Harbor server")
            if let words { #expect(said.hasSuffix(words), "\(state): \(said)") } else { #expect(!said.contains(screen), "\(state)") }
            #expect(store.checksAgain == again, "\(state) takes=\(takes)")
            #expect(secrets.replaces(button, on: card) == takes, "\(state) takes=\(takes)")
            #expect(!secrets.replaces(decline, on: card))
        }
    }
}

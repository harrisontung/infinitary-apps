import Foundation

/// The keyring of a Linux computer reached from this phone (docs/secrets.md, "From a phone"): what its own secret store
/// needs before Secrets can open there, and the password its owner types here to unlock it or to make it.
extension PhoneApprovals {
    public struct Store: Decodable, Sendable, Equatable {
        /// `checking`, `locked`, `no-keyring`, `no-store`, `unanswered`, `empty` or `restart`; one this phone does not know reads as unanswered.
        public let state: String
        /// Whether a typed keyring password opens it or makes its keyring.
        public let takesPassword: Bool
        /// The exact line that installs a store there.
        public let install: String?
        public let installRestarts: Bool?
        /// While the computer waits locked since its start.
        public let restart: String?

        /// Whether the password asked for makes a keyring, or nil where this store takes none now.
        public var makes: Bool? {
            guard takesPassword else { return nil }
            return state == "locked" ? false : state == "no-keyring" ? true : nil
        }

        /// Whether the form offers to read the store again: where it takes no password and something still has to change there.
        public var checksAgain: Bool { makes == nil && state != "empty" }

        /// What it needs, said over the form, and where only the computer's own screen opens it, that too.
        public func words(_ computer: String) -> String {
            guard !takesPassword, state == "locked" || state == "no-keyring" else { return needs(computer) }
            return needs(computer) + "\n" + PhoneMessages.settingsSecretsUnlockScreenThere(mac: computer)
        }

        private func needs(_ computer: String) -> String {
            switch state {
            case "checking": PhoneMessages.phoneSecretsKeyringChecking(computer: computer)
            case "locked": PhoneMessages.phoneSecretsKeyringLocked(computer: computer)
            case "no-keyring": PhoneMessages.phoneSecretsKeyringNotSetUp(computer: computer)
            case "no-store": install == nil ? PhoneMessages.phoneSecretsKeyringNoStoreOther(computer: computer)
                : PhoneMessages.phoneSecretsKeyringNoStore(computer: computer)
            case "empty": PhoneMessages.phoneSecretsKeyringOpen(computer: computer)
            case "restart": PhoneMessages.settingsSecretsRestartToUseThere(mac: computer)
            default: PhoneMessages.secretsKeyringUnanswered(computer: computer)
            }
        }

        /// The Secrets approvals row in a few words.
        public var summary: String {
            switch state {
            case "locked": PhoneMessages.settingsSecretsStorageLocked()
            case "no-keyring": PhoneMessages.settingsSecretsStorageNoKeyring()
            case "no-store": PhoneMessages.settingsSecretsStorageNoStore()
            case "checking", "empty": PhoneMessages.phoneSettingsStateOff()
            case "restart": PhoneMessages.settingsSecretsStorageUnavailable()
            default: PhoneMessages.settingsSecretsStorageUnanswered()
            }
        }
    }
}

/// The person's own check on this phone before it sends a keyring password: Face ID, a fingerprint or the passcode,
/// asked for that one request with the sentence that says what it does.
@MainActor public struct PhoneKeyringGate {
    let confirm: @MainActor (String) async -> PhoneBrowserGate.Answer
    public init(confirm: @escaping @MainActor (String) async -> PhoneBrowserGate.Answer) { self.confirm = confirm }
}

extension PhoneSecrets {
    /// What the computer's store needs now; nil where nothing is asked of this phone.
    public var store: PhoneApprovals.Store? { approvals?.store }

    /// An older home whose storage reads locked cannot take a password from here, so the page says what to update.
    public var homeNeedsUpdate: Bool { approvals?.availability == "locked" && store == nil && !homeTakesKeyring }

    /// Whether Secrets approvals has something to show in Settings.
    public var showsApprovals: Bool { standing != .unavailable || store != nil || homeNeedsUpdate }

    /// Whether the computer waits locked since its start and this phone can unlock it.
    public var waitsForKeyring: Bool { store?.restart != nil && store?.makes == false }

    /// Whether this card asks to keep a secret while the store needs its keyring first: the form then takes the place of
    /// the card's fields and, where it takes the password, of the button that saves or opens a prompt. With no store the
    /// card keeps its own Check again, which its words name.
    public func keyringFirst(_ card: PhoneCard) -> Bool {
        guard !card.isPast, card.author == "host", card.id.hasPrefix(PhoneContract.secretAskCardPrefix), let store else { return false }
        return store.makes != nil || store.install != nil
    }

    /// Whether the form stands in for this button of the card: its default, never the one that declines.
    public func replaces(_ action: PhoneJSON, on card: PhoneCard) -> Bool {
        keyringFirst(card) && store?.makes != nil && action["default"].flag && !action["declines"].flag
    }

    /// Sends a typed keyring password once the person confirmed this one request, and answers what to say, or nil once
    /// the keyring is open. Nothing is sent without a password, with two that differ, where the store takes none, or
    /// without the confirmation. Nothing here keeps the password after the call.
    public func openKeyring(_ password: String, again: String, gate: PhoneKeyringGate) async -> String? {
        let computer = computerName
        guard let makes = store?.makes, !password.isEmpty else { return nil }
        if makes, password != again { return PhoneMessages.settingsSecretsKeyringDiffer() }
        let reason = makes ? PhoneMessages.phoneSecretsKeyringConfirmMake(computer: computer)
            : PhoneMessages.phoneSecretsKeyringConfirmUnlock(computer: computer)
        switch await gate.confirm(reason) {
        case .yes: break
        case .no: return PhoneMessages.phoneSecretsKeyringNotConfirmed()
        case .noLock: return PhoneMessages.phoneSecretsKeyringNoLock()
        }
        let words: String?
        do {
            words = switch try await sendKeyring(password, create: makes) {
            case "unlocked": nil
            case "wrong": PhoneMessages.settingsSecretsKeyringWrong(mac: computer)
            case "changed": PhoneMessages.settingsSecretsKeyringChanged(mac: computer)
            case "elsewhere": PhoneMessages.settingsSecretsUnlockScreenThere(mac: computer)
            case "restart": PhoneMessages.settingsSecretsRestartToUseThere(mac: computer)
            default: PhoneMessages.settingsSecretsKeyringUnanswered(mac: computer)
            }
        } catch {
            // Out of reach, a read would fail too; the next reach reads again.
            return error.localizedDescription
        }
        await read()
        return words
    }
}

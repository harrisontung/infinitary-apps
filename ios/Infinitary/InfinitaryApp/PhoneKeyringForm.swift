import InfinitaryKit
import LocalAuthentication
import SwiftUI

extension PhoneBrowserGate {
    /// Face ID, a fingerprint or the passcode, asked afresh each time: no earlier answer is reused.
    static func ask(_ reason: String) async -> Answer {
        let context = LAContext()
        context.touchIDAuthenticationAllowableReuseDuration = 0
        var problem: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &problem) else {
            return problem?.code == LAError.passcodeNotSet.rawValue ? .noLock : .no
        }
        return (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)) == true ? .yes : .no
    }
}

extension PhoneKeyringGate {
    static let phone = PhoneKeyringGate { await PhoneBrowserGate.ask($0) }
}

/// What a Linux computer's keyring needs, and its password typed here (docs/ios.md, "A keyring's password"): on
/// Secrets approvals, on an ask to keep a secret, and from the notice under the message box after a restart. The fields
/// empty as they are sent and as the form leaves.
struct PhoneKeyringForm: View {
    let secrets: PhoneSecrets
    let session: ReadOnlySession
    /// An ask's card with no store keeps its own Check again, so the form there adds none.
    var onCard = false
    /// Once the keyring is open.
    var opened: () -> Void = {}
    @State private var password = ""
    @State private var again = ""
    @State private var busy = false
    @State private var said: String?
    @FocusState private var focus: Field?

    private enum Field { case password, again }

    var body: some View {
        if let store = secrets.store {
            VStack(alignment: .leading, spacing: PhoneTheme.space2) {
                Text(store.words(session.mac.name)).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("keyring-state")
                if let install = store.install { installLine(install, restarts: store.installRestarts == true) }
                if let makes = store.makes { fields(makes) } else if store.checksAgain, !onCard { checkAgain }
                if let said {
                    Text(said).font(PhoneFont.callout).foregroundStyle(PhoneTheme.warning)
                        .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("keyring-said")
                }
            }
            .onChange(of: store.makes) { empty() }
            .onDisappear { empty() }
        }
    }

    @ViewBuilder private func installLine(_ line: String, restarts: Bool) -> some View {
        Text(line).font(PhoneFont.data).foregroundStyle(PhoneTheme.text).textSelection(.enabled)
            .environment(\.layoutDirection, .leftToRight)
            .padding(PhoneTheme.space3).frame(maxWidth: .infinity, alignment: .leading).phoneInput()
            .accessibilityIdentifier("keyring-install")
        if restarts {
            Text(PhoneMessages.phoneSecretsKeyringInstallRestart(computer: session.mac.name))
                .font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
        }
    }

    @ViewBuilder private func fields(_ makes: Bool) -> some View {
        Text(makes ? PhoneMessages.settingsSecretsKeyringSetUpHow(mac: session.mac.name)
            : PhoneMessages.settingsSecretsKeyringUnlockHow(mac: session.mac.name))
            .font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary).fixedSize(horizontal: false, vertical: true)
        field(PhoneMessages.settingsSecretsKeyringPassword(), $password, .password, last: !makes)
        if makes { field(PhoneMessages.settingsSecretsKeyringPasswordAgain(), $again, .again, last: true) }
        PhoneChoiceRow {
            Button(action: send) {
                HStack(spacing: 6) {
                    Text(makes ? PhoneMessages.secretsAskSetUpKeyring() : PhoneMessages.secretsAskUnlock())
                    if busy { ProgressView().controlSize(.mini).accessibilityLabel(PhoneMessages.phoneCommonSending()) }
                }
            }
            .buttonStyle(PhoneChoiceStyle(.primary))
            .disabled(busy || !session.canChange || password.isEmpty || (makes && again.isEmpty))
            .accessibilityIdentifier("keyring-send")
        }
    }

    private var checkAgain: some View {
        PhoneChoiceRow {
            Button {
                busy = true
                Task { await secrets.read(); busy = false }
            } label: {
                HStack(spacing: 6) {
                    Text(PhoneMessages.secretsAskCheckAgain())
                    if busy { ProgressView().controlSize(.mini).accessibilityHidden(true) }
                }
            }
            // A read out of reach fails and takes this page away; the phone reads again by itself once it reconnects.
            .buttonStyle(PhoneChoiceStyle(.secondary)).disabled(busy || session.contact != "in-reach")
            .accessibilityIdentifier("keyring-check-again")
        }
    }

    private func field(_ label: String, _ text: Binding<String>, _ which: Field, last: Bool) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(PhoneFont.subheadline.weight(.medium)).foregroundStyle(PhoneTheme.text).accessibilityHidden(true)
            SecureField("", text: text)
                .textFieldStyle(.phone).textContentType(.password)
                .autocorrectionDisabled().textInputAutocapitalization(.never)
                .focused($focus, equals: which).submitLabel(last ? .done : .next)
                .onSubmit { if last { send() } else { focus = .again } }
                .disabled(busy || !session.canChange)
                .accessibilityLabel(label)
                .accessibilityIdentifier(which == .password ? "keyring-password" : "keyring-again")
        }
    }

    private func empty() { password = ""; again = "" }

    private func send() {
        guard !busy, let makes = secrets.store?.makes, !password.isEmpty else { return }
        if makes, password != again { said = PhoneMessages.settingsSecretsKeyringDiffer(); empty(); focus = .password; return }
        let typed = (password, again)
        empty()
        focus = nil
        busy = true
        said = nil
        Task {
            said = await secrets.openKeyring(typed.0, again: typed.1, gate: .phone)
            busy = false
            if said == nil { opened() }
        }
    }
}

/// Under the message box while the computer waits locked since its start: what waits, and Unlock, which opens the form.
struct PhoneKeyringNotice: View {
    let session: ReadOnlySession
    @Environment(PhoneSecrets.self) private var secrets: PhoneSecrets?

    var body: some View {
        if let secrets, secrets.waitsForKeyring { PhoneKeyringWaits(secrets: secrets, session: session) }
    }
}

/// The notice itself, a view of its own so that its open sheet goes with it: the next lock starts with the sheet closed.
private struct PhoneKeyringWaits: View {
    let secrets: PhoneSecrets
    let session: ReadOnlySession
    @State private var open = false
    /// The sheet takes its content's height, so the button sits right under the field.
    @State private var height: CGFloat = 260

    var body: some View {
        VStack(spacing: PhoneTheme.space2) {
            Text(PhoneMessages.phoneSecretsKeyringLocked(computer: session.mac.name))
                .font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary)
                .frame(maxWidth: .infinity).multilineTextAlignment(.center)
                .accessibilityIdentifier("keyring-notice")
            PhoneChoiceRow {
                Button(PhoneMessages.secretsAskUnlock()) { open = true }
                    .buttonStyle(PhoneChoiceStyle(.secondary)).accessibilityIdentifier("keyring-notice-unlock")
            }
        }
        .sheet(isPresented: $open) {
            ScrollView {
                PhoneKeyringForm(secrets: secrets, session: session) { open = false }
                    .padding(PhoneTheme.space4).frame(maxWidth: .infinity, alignment: .leading)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
            }
            .presentationDetents([.height(height), .large]).presentationDragIndicator(.visible).phoneSheetSurface()
        }
    }
}

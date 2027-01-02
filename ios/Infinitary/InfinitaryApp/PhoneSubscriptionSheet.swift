import InfinitaryKit
import SwiftUI
import UIKit

/// The steps of connecting, renewing and managing a subscription (docs/ios.md, "Subscriptions from the phone"), drawn
/// as the computer's script answers them: one sheet over Home or over Settings.
struct PhoneSubscriptionSheet: View {
    @Bindable var subscriptions: PhoneSubscriptions
    let step: PhoneSignInStep
    @State private var draft = ""
    @FocusState private var typing: Bool
    @Environment(\.openURL) private var openURL

    /// The bar's own Close stands for a step's.
    private var buttons: [PhoneSignInStep.Button] { step.buttons.filter { $0.id != "close" } }
    private var stops: [PhoneStop] {
        step.choices.map { choice in PhoneStop(id: choice.id, press: { subscriptions.press(choice.id) }) }
            + (step.field == nil ? [] : [PhoneStop(id: Self.fieldStop, press: { typing = true })])
            + step.links.compactMap { link in URL(string: link.url).map { url in PhoneStop(id: link.url, press: { openURL(url) }) } }
            + buttons.map { button in PhoneStop(id: button.id, press: { if button.busy != true { subscriptions.press(button.id) } }) }
    }
    private static let fieldStop = "field"
    private var pageUp: Binding<Bool> {
        Binding(get: { subscriptions.page != nil }, set: { if !$0 { subscriptions.page = nil } })
    }

    var body: some View {
        NavigationStack {
            PhoneStopsPage(stops: stops, active: !typing && subscriptions.page == nil, back: subscriptions.close) { ring in
                Text(step.title).font(PhoneFont.title).fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader).accessibilityIdentifier("sign-in-title")
                if !step.lines.isEmpty {
                    VStack(alignment: .leading, spacing: PhoneTheme.space2) {
                        ForEach(Array(step.lines.enumerated()), id: \.offset) { at, line in
                            Text(line).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
                                .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("sign-in-line-\(at)")
                        }
                    }
                }
                if let code = step.code {
                    Text(code).font(.custom("JetBrainsMono-Regular", size: 28, relativeTo: .title)).textSelection(.enabled)
                        .lineLimit(1).minimumScaleFactor(0.5)
                        .frame(maxWidth: .infinity).padding(PhoneTheme.space4).phoneInput()
                        .accessibilityIdentifier("sign-in-code")
                }
                if let command = step.command {
                    Text(command).font(PhoneFont.data).textSelection(.enabled)
                        .environment(\.layoutDirection, .leftToRight)
                        .frame(maxWidth: .infinity, alignment: .leading).padding(PhoneTheme.space3).phoneInput()
                        .accessibilityIdentifier("sign-in-command")
                }
                if !step.choices.isEmpty { PhoneSignInChoices(choices: step.choices, ring: ring) { subscriptions.press($0) } }
                if let field = step.field { entry(field, ring) }
                ForEach(step.links, id: \.url) { link in
                    if let url = URL(string: link.url) {
                        Link(link.label, destination: url).font(PhoneFont.callout).foregroundStyle(PhoneTheme.accent).frame(minHeight: 44)
                            .phoneStop(link.url, ring)
                    }
                }
                if let waiting = step.waiting {
                    HStack(spacing: PhoneTheme.space2) {
                        ProgressView().controlSize(.small)
                        Text(waiting).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
                    }
                    .accessibilityElement(children: .combine).accessibilityIdentifier("sign-in-waiting")
                }
                if let problem = step.problem {
                    Text(problem).font(PhoneFont.callout).foregroundStyle(PhoneTheme.warning)
                        .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("sign-in-problem")
                }
                PhoneChoiceRow {
                    ForEach(buttons) { button in
                        Button(button.label) { subscriptions.press(button.id) }
                            .buttonStyle(PhoneChoiceStyle(primary: button.tone == .primary, danger: button.tone == .danger))
                            .disabled(button.busy == true)
                            .accessibilityIdentifier("sign-in-\(button.id)").phoneStop(button.id, ring)
                    }
                }
                if let foot = step.foot { PhoneNoteLine(foot).accessibilityIdentifier("sign-in-foot") }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(PhoneMessages.phoneCommonClose()) { subscriptions.close() }.accessibilityIdentifier("sign-in-close")
                }
            }
        }
        .onChange(of: step.id, initial: true) { draft = step.field?.value ?? "" }
        .onChange(of: step.problem) { _, problem in
            if let problem { AccessibilityNotification.Announcement(problem).post() }
        }
        .sheet(isPresented: pageUp) {
            if let url = subscriptions.page { PhoneSignInPageView(url: url).ignoresSafeArea() }
        }
        // A pull that slips never stops a sign-in under way: Cancel and Close do.
        .interactiveDismissDisabled(step.waiting != nil || step.field != nil)
        .font(PhoneFont.body).foregroundStyle(PhoneTheme.text).tint(PhoneTheme.accent)
        .presentationDragIndicator(.visible).phoneSheetSurface()
    }

    @ViewBuilder private func entry(_ field: PhoneSignInStep.Field, _ ring: PhoneStopRing) -> some View {
        let ready = !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !subscriptions.sending
        let send = { if ready { typing = false; subscriptions.enter(draft) } }
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            Text(field.label).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary).accessibilityHidden(true)
            Group {
                if field.secret { SecureField(field.placeholder ?? "", text: $draft) }
                else { TextField(field.placeholder ?? "", text: $draft) }
            }
            .textFieldStyle(.phone).textInputAutocapitalization(.never).autocorrectionDisabled()
            .focused($typing).submitLabel(.go).onSubmit(send)
            .onKeyPress(.escape) { subscriptions.close(); return .handled }
            .accessibilityLabel(field.label).accessibilityIdentifier("sign-in-field").phoneStop(Self.fieldStop, ring)
            PhoneChoiceRow {
                Button(field.send, action: send).buttonStyle(PhoneChoiceStyle(primary: !step.buttons.contains { $0.tone == .primary }))
                    .disabled(!ready).accessibilityIdentifier("sign-in-send")
            }
        }
    }
}

/// The subscriptions to pick from, one row each, as Home and the sheet list them.
struct PhoneSignInChoices: View {
    let choices: [PhoneSignInStep.Choice]
    var ring = PhoneStopRing(at: nil)
    let press: (String) -> Void

    var body: some View {
        PhoneList {
            ForEach(choices) { choice in
                Button { press(choice.id) } label: {
                    HStack(spacing: PhoneTheme.space3) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(choice.label).font(PhoneFont.body).foregroundStyle(PhoneTheme.text)
                            if let note = choice.note { Text(note).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary) }
                        }.multilineTextAlignment(.leading)
                        Spacer(minLength: 0)
                        PhoneSymbol.rowChevron.foregroundStyle(PhoneTheme.muted).accessibilityHidden(true)
                    }
                    .padding(.horizontal, PhoneTheme.space4).padding(.vertical, PhoneTheme.space3)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                }
                .buttonStyle(PhoneRowStyle())
                .accessibilityIdentifier("sign-in-choice-\(choice.id)").phoneStop(choice.id, ring)
            }
        }
    }
}

/// Home on a first mate with no usable subscription: the computer's first launch, on the phone.
struct PhoneConnectHome: View {
    let session: ReadOnlySession
    let subscriptions: PhoneSubscriptions
    let home: PhoneSignInHome
    let pan: PanReading
    @Environment(PhoneMessageContext.self) private var messageContext
    @State private var ring: String?

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: PhoneTheme.space3) {
                    PhoneCrewScene(session: session, pan: pan).frame(maxWidth: .infinity).frame(height: 176)
                    Text(home.title).font(PhoneFont.title).foregroundStyle(PhoneTheme.text)
                        .accessibilityAddTraits(.isHeader).accessibilityIdentifier("connect-title")
                    Text(home.line).font(PhoneFont.subheadline).foregroundStyle(PhoneTheme.secondary)
                        .accessibilityIdentifier("connect-line")
                    if let problem = home.problem {
                        Text(problem).font(PhoneFont.callout).foregroundStyle(PhoneTheme.warning).accessibilityIdentifier("connect-problem")
                    }
                    if !home.choices.isEmpty {
                        PhoneSignInChoices(choices: home.choices, ring: PhoneStopRing(at: ring)) { subscriptions.pressHome($0) }
                            .frame(maxWidth: 420).padding(.top, PhoneTheme.space2)
                            .disabled(!session.canChange)
                    }
                }
                .multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.vertical, PhoneTheme.space4)
            }
            .background {
                PhoneBrowsingKeys(active: session.canChange && messageContext.cardsVisible, returnOpens: true, keys: [.up, .down, .next, .open, .stop],
                                  yieldsToPresentations: true, yieldsToTextInput: true) { key in
                    let stops = home.choices.map(\.id)
                    guard !stops.isEmpty else { return }
                    let at = ring.flatMap { stops.firstIndex(of: $0) }
                    switch key {
                    case .up: ring = stops[max((at ?? 1) - 1, 0)]
                    case .down: ring = stops[at.map { min($0 + 1, stops.count - 1) } ?? 0]
                    case .next: ring = stops[at.map { ($0 + 1) % stops.count } ?? 0]
                    case .open: if let ring { subscriptions.pressHome(ring) }
                    case .stop: ring = nil
                    case .left, .right: break
                    }
                    if let ring { proxy.scrollTo(ring) }
                }.frame(width: 0, height: 0).accessibilityHidden(true)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .contain).accessibilityIdentifier("connect-home")
    }
}

/// Keeps the subscriptions read while they are needed, and shows their steps over Home or over Settings.
struct PhoneSubscriptionSteps: ViewModifier {
    let session: ReadOnlySession
    let place: PhoneSubscriptions.Place
    @Environment(PhoneSubscriptions.self) private var subscriptions: PhoneSubscriptions?
    @Environment(\.scenePhase) private var phase

    private struct Reads: Hashable { let needed: Bool; let revision: Int }
    private var reads: Reads {
        Reads(needed: place == .home && session.firstRun?.gateOpen == true || shown != nil, revision: session.settingsRevision)
    }
    private var shown: PhoneSignInStep? { subscriptions.flatMap { $0.place == place ? $0.step : nil } }
    private var up: Binding<Bool> { Binding(get: { shown != nil }, set: { if !$0 { subscriptions?.close() } }) }

    func body(content: Content) -> some View {
        content
            .task(id: reads) { if reads.needed, let subscriptions { await session.follow { await subscriptions.read() } } }
            .onChange(of: session.contact) { if place == .home { subscriptions?.returned() } }
            .onChange(of: phase) { _, phase in if phase == .active, place == .home { subscriptions?.returned() } }
            .sheet(isPresented: up) {
                if let subscriptions, let shown { PhoneSubscriptionSheet(subscriptions: subscriptions, step: shown) }
            }
    }
}

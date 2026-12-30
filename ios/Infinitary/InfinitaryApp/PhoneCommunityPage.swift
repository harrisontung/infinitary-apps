import InfinitaryKit
import SwiftUI

/// Settings → Community on the phone: a switch between Find, what people share, Added, what this person took, and Mine,
/// what they made, each kind its own section with its rows' presses, and the project's pages under Find. A press that has
/// the computer put up a card, such as Add's, leaves for Home, where `raised` shows it.
struct PhoneCommunityView: View {
    let page: PhoneCommunityPage
    let community: PhoneCommunity
    let raised: (String) -> Void
    let back: () -> Void
    @Environment(\.openURL) private var openURL
    @FocusState private var finding: Bool
    @State private var words = ""
    @State private var asking: Asked?
    /// Whether the page still shows once a press is answered: a person who left it is not brought to the card.
    @State private var showing = true

    private struct Asked { let row: String; let press: PhoneCommunityPage.Press; let ask: PhoneCommunityPage.Press.Ask }

    private static let sidesStop = "community-sides", findStop = "community-find", kindsStop = "community-kinds"
    private static let retryStop = "community-retry"

    private var stops: [PhoneStop] {
        var stops: [PhoneStop] = []
        if let sides = page.sides { stops.append(PhoneStop(id: Self.sidesStop, step: { step(sides, by: $0, choose: showSide) })) }
        if let find = page.find {
            stops.append(PhoneStop(id: Self.findStop, press: { finding = true }))
            if let kinds = find.kinds { stops.append(PhoneStop(id: Self.kindsStop, step: { step(kinds, by: $0, choose: showKind) })) }
        }
        if page.notice?.retry != nil { stops.append(PhoneStop(id: Self.retryStop, press: retry)) }
        for section in page.sections {
            for row in section.rows {
                stops += row.presses.map { press in PhoneStop(id: Self.stop(row, press), press: { self.press(row, press) }) }
            }
            if section.more != nil { stops.append(PhoneStop(id: "community-more-\(section.id)", press: { more(section) })) }
        }
        return stops + (page.links?.rows ?? []).map { link in PhoneStop(id: "community-\(link.id)", press: { open(link) }) }
    }

    fileprivate static func stop(_ row: PhoneCommunityPage.Row, _ press: PhoneCommunityPage.Press) -> String {
        "community-\(press.kind.rawValue)-\(row.id)"
    }

    var body: some View {
        PhoneStopsPage(stops: stops, active: !finding, back: back) { ring in
            if let sides = page.sides {
                PhonePills(name: sides.name, choices: sides.choices, value: sides.value, choose: showSide)
                    .accessibilityIdentifier(Self.sidesStop).phoneStop(Self.sidesStop, ring)
            }
            if let find = page.find { self.find(find, ring) }
            if let notice = page.notice { self.notice(notice, ring) }
            if let none = page.none { PhoneNoteLine(none).accessibilityIdentifier("community-none") }
            ForEach(page.sections) { section in
                PhoneCommunitySection(section: section, community: community, ring: ring, press: press, more: more)
            }
            if let links = page.links { PhoneCommunityLinks(links: links, ring: ring, open: open) }
        }
        .alert(asking?.ask.question ?? "", isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }),
               presenting: asking) { asked in
            Button(asked.ask.confirm, role: .destructive) { send(asked.press, on: asked.row) }
            Button(asked.ask.keep, role: .cancel) {}
        }
        .onAppear { showing = true; words = community.words }
        .onDisappear { showing = false; community.restart() }
    }

    private func find(_ find: PhoneCommunityPage.Find, _ ring: PhoneStopRing) -> some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space3) {
            TextField(find.label, text: $words).textFieldStyle(.phone)
                .focused($finding).submitLabel(.search).autocorrectionDisabled().textInputAutocapitalization(.never)
                .onChange(of: words) { _, words in Task { await community.find(words) } }
                .onKeyPress(.escape) {
                    if words.isEmpty { finding = false } else { words = "" }
                    return .handled
                }
                // Tab leaves the field for the page's stops, which take the keys again.
                .onKeyPress(.tab) { finding = false; return .handled }
                .accessibilityIdentifier(Self.findStop).phoneStop(Self.findStop, ring)
            if let kinds = find.kinds {
                PhonePills(name: kinds.name, choices: kinds.choices, value: kinds.value, choose: showKind)
                    .accessibilityIdentifier(Self.kindsStop).phoneStop(Self.kindsStop, ring)
            }
        }
    }

    private func notice(_ notice: PhoneCommunityPage.Notice, _ ring: PhoneStopRing) -> some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            PhoneNoteLine(notice.text).accessibilityIdentifier("community-notice")
            if let label = notice.retry {
                Button(label, action: retry).buttonStyle(PhoneChoiceStyle(.secondary))
                    .accessibilityIdentifier(Self.retryStop).phoneStop(Self.retryStop, ring, outset: 4)
            }
        }
    }

    /// The choice one step along, for the left and right arrows; the ends hold.
    private func step(_ choices: PhoneCommunityPage.Choices, by offset: Int, choose: (String) -> Void) {
        if let next = PhonePills.step(choices.choices, from: choices.value, by: offset) { choose(next) }
    }

    private func showSide(_ side: String) {
        guard let side = PhoneCommunity.Side(rawValue: side) else { return }
        finding = false
        Task { await community.choose(side) }
    }

    private func showKind(_ kind: String) { Task { await community.choose(kind: kind) } }

    private func more(_ section: PhoneCommunityPage.Section) { Task { await community.more(section) } }

    private func retry() { Task { await community.read(fresh: true) } }

    private func press(_ row: PhoneCommunityPage.Row, _ press: PhoneCommunityPage.Press) {
        guard community.canPress, !community.pressing.contains(row.id) else { return }
        finding = false
        if let ask = press.ask { asking = Asked(row: row.id, press: press, ask: ask) } else { send(press, on: row.id) }
    }

    private func send(_ press: PhoneCommunityPage.Press, on row: String) {
        Task { if let card = await community.press(press, on: row), showing { raised(card) } }
    }

    private func open(_ link: PhoneCommunityPage.Link) {
        if let url = URL(string: link.url) { openURL(url) }
    }
}

/// One kind of item on the side shown: its heading, its rows and the way to those left out.
private struct PhoneCommunitySection: View {
    let section: PhoneCommunityPage.Section
    let community: PhoneCommunity
    let ring: PhoneStopRing
    let press: (PhoneCommunityPage.Row, PhoneCommunityPage.Press) -> Void
    let more: (PhoneCommunityPage.Section) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            PhoneSectionLabel(section.label)
            if let empty = section.empty {
                PhoneNoteLine(empty, color: PhoneTheme.muted).accessibilityIdentifier("community-empty-\(section.id)")
            }
            if !section.rows.isEmpty { PhoneList { ForEach(section.rows) { row($0) } } }
            if let words = section.more?.label {
                Button(words) { more(section) }.buttonStyle(PhoneChoiceStyle(.secondary))
                    .accessibilityIdentifier("community-more-\(section.id)").phoneStop("community-more-\(section.id)", ring, outset: 4)
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("community-section-\(section.id)")
    }

    /// One short button stands beside the row's words. Two, or Mine's long Share new version, would squeeze them, so
    /// they go under, and Mine's Share with them to keep its rows alike.
    private func row(_ row: PhoneCommunityPage.Row) -> some View {
        let beside = row.presses.count == 1 && row.presses[0].kind != .share
        return PhoneCommunityRow(title: row.name, lines: row.lines, id: "community-item-\(row.id)") {
            if let error = row.error {
                Text(error).font(PhoneFont.caption).foregroundStyle(PhoneTheme.warning)
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("community-error-\(row.id)")
            }
            if !beside, !row.presses.isEmpty {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: PhoneTheme.space3) { buttons(row) }
                    VStack(alignment: .leading, spacing: PhoneTheme.space3) { buttons(row) }
                }
                .padding(.top, PhoneTheme.space2)
            }
        } trailing: {
            if let state = row.state {
                Text(state).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary)
                    .accessibilityIdentifier("community-state-\(row.id)")
            }
            if beside { buttons(row) }
        }
    }

    private func buttons(_ row: PhoneCommunityPage.Row) -> some View {
        ForEach(row.presses, id: \.kind) { press in
            let id = PhoneCommunityView.stop(row, press)
            Button(press.label) { self.press(row, press) }
                .buttonStyle(PhoneChoiceStyle(press.kind == .remove ? .danger : .secondary)).fixedSize()
                .disabled(!community.canPress || community.pressing.contains(row.id))
                .accessibilityLabel(press.name).accessibilityIdentifier(id)
                .phoneStop(id, ring, outset: 4)
        }
    }
}

/// The project's own pages, each opened in the phone's browser.
private struct PhoneCommunityLinks: View {
    let links: PhoneCommunityPage.Links
    let ring: PhoneStopRing
    let open: (PhoneCommunityPage.Link) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            PhoneSectionLabel(links.label)
            PhoneList {
                ForEach(links.rows) { link in
                    PhoneCommunityRow(title: link.title, lines: [link.line], id: "community-row-\(link.id)") {
                    } trailing: {
                        Button(links.open) { open(link) }.buttonStyle(PhoneChoiceStyle(.secondary))
                            .accessibilityLabel(link.name).accessibilityIdentifier("community-\(link.id)")
                            .phoneStop("community-\(link.id)", ring, outset: 4)
                    }
                }
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("community-links")
    }
}

/// A name over its lines, with one control or word after them.
private struct PhoneCommunityRow<Below: View, Trailing: View>: View {
    let title: String
    let lines: [String]
    let id: String
    @ViewBuilder let below: () -> Below
    @ViewBuilder let trailing: () -> Trailing

    var body: some View {
        HStack(alignment: .center, spacing: PhoneTheme.space3) {
            VStack(alignment: .leading, spacing: 2) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(PhoneFont.body).foregroundStyle(PhoneTheme.text)
                    ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                        Text(line).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityElement(children: .combine).accessibilityIdentifier(id)
                below()
            }
            Spacer(minLength: 0)
            trailing()
        }
        .padding(.horizontal, PhoneTheme.space4).padding(.vertical, PhoneTheme.space3)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
    }
}

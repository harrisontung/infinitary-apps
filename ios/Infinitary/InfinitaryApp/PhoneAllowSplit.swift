import InfinitaryKit
import SwiftUI
import UIKit

/// An approval's Allow button with the menu of its yeses, the Mac's `AllowSplit` (docs/ios.md, "The Allow button's menu").
struct PhoneAllowSplit: View {
    let cardID: String
    let menu: PhoneAllowMenu
    /// The picked yes's words, such as Allow for this task.
    let label: String
    let identifier: String
    let kind: PhoneChoiceStyle.Kind
    let armed: Bool
    let sending: Bool
    let keys: Bool
    /// Keeps the kind a row picks in the card's draft, nil for the card's own start.
    let choose: @MainActor (String?) -> Void
    let press: @MainActor () -> Void

    var body: some View {
        PhoneMenuSplit(
            words: Text(label), spoken: label, reach: menu.reach, follows: nil, identifier: identifier, kind: kind, armed: armed, sending: sending,
            chevron: .init(label: PhoneMessages.allowMenuChevron(button: label), value: nil, identifier: "allow-menu"),
            chord: keys ? .init(words: PhoneMessages.commandCardsReviewModel(), key: "2") : nil,
            menu: PhoneAllowMenuRows(cardID: cardID, rows: menu.rows, choose: choose), press: press)
    }
}

/// The menu's rows as UIKit draws them: the narrowest yes first, and those that last until the person ends them apart,
/// below a separator. An open menu picks only for the card it was opened on, so its rows keep that card's own `choose`.
struct PhoneAllowMenuRows: PhoneSplitMenu {
    let cardID: String
    let rows: [PhoneAllowMenu.Row]
    let choose: @MainActor (String?) -> Void

    var drawn: AnyHashable { [AnyHashable(cardID), AnyHashable(rows)] }
    var order: UIContextMenuConfiguration.ElementOrder { .fixed }

    func built(_ latest: @escaping @MainActor () -> (any PhoneSplitMenu)?) -> UIMenu {
        let lasting = rows.filter(\.lasting).map(row)
        return UIMenu(title: PhoneMessages.allowMenuHead(), children: rows.filter { !$0.lasting }.map(row)
            + (lasting.isEmpty ? [] : [UIMenu(options: .displayInline, children: lasting)]))
    }

    @MainActor private func row(_ row: PhoneAllowMenu.Row) -> UIAction {
        let action = UIAction(title: row.title, subtitle: row.detail, attributes: row.enabled ? [] : .disabled,
                              state: row.chosen ? .on : .off) { _ in choose(row.pick) }
        action.accessibilityIdentifier = "allow-\(row.id)"
        return action
    }
}

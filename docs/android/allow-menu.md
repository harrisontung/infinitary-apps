# The Allow button's menu

Two or more yeses to one ask draw as one Allow button with a menu of them (`AllowButton.kt`), under the iPhone's rules (`docs/ios.md`, "The Allow button's menu").
`MenuSplitButton.kt` is the split button it shares with the review buttons (`docs/android/review-button-model-menu.md`) and the approval's settings (`docs/android/approval-settings-menu.md`):
the chevron,
or a long press on the words,
opens the menu.
`PhoneAllowMenu` in the kit is the one reading of the card's yeses, and the deck's throw reads the card it draws (`CardDeckBridge.drawn`).

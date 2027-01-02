# Subscriptions from the phone

A phone that controls the first mate connects, renews, renames, pauses and disconnects subscriptions with the iPhone's steps and rules (`docs/ios.md`, "Subscriptions from the phone").
They open from Home on a first mate with none, from Intelligence and from a card's Sign in.
The steps come from the same script as the Settings pages; the kit's `PhoneSubscriptions` runs it, and `SubscriptionSheet.kt` draws its step.
The owner confirms each connection, renewal and disconnection with the fingerprint, face or screen lock (`BiometricPrompt`), and a phone with no screen lock is refused and told to set one.
A provider's page opens in a Custom Tab, or in the phone's browser where none offers them, and the sheet reads its sign-in again by its id as the app comes back in front.
A typed code or key is never saved with the screen's state, so a rotation keeps the step and drops the words.
`PhoneSubscriptionsTest` holds what the app adds to the script,
and the `subscriptions` and `subscriptions-manage` journeys drive it against stand-in providers (`tests/helpers/phoneSignIns.ts`),
on a phone and the tablet.

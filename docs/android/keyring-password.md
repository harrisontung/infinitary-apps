# A keyring's password

While a Linux computer's secret store needs its keyring unlocked or made,
Secrets approvals shows what it needs and takes the keyring's password (`KeyringForm.kt`,
`PhoneKeyring.kt`;
`docs/secrets.md`,
"From a phone").
The screen lock, a fingerprint or a face confirms each send (`askTheOwner`, the question a task's browser asks), and the fields clear once the password goes.
Where the form takes no password it has Check again, which reads the store once more and is off while the computer is out of reach.
The same form stands in an ask card's foot in place of its fields and its Save,
above the card's own Check again where no store is installed,
and a notice under the message box opens it while the computer waits locked since its start.
The `cards-keyring` part (`CardsKeyringJourney`) runs the install line of a server with no store,
makes a keyring after a mismatch and a cancelled confirmation,
unlocks it from an ask card after a wrong password,
then unlocks it from the notice once Infinitary restarted there,
over the test home's stand-in keyring (`tests/helpers/phoneKeyring.ts`),
and checks that no file or card there holds a password.

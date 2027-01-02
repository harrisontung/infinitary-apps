# A validation card says where it stands

An outside report (#4042) showed a reviewer writing that two consents were approved before anyone had answered, and the app passing those words on without saying that both questions still waited.
A `tasks` read by key now also lists in `consents` each card that asks a recorded live validation request, and each such request no card has asked yet, by its `request` id, with its state, who answered it and what that allows; a card read carries the same in `consent`.
Three states are new: `unasked`, `lapsed` and `mixed`.
The answer to `emit_card` on the Firstmate's own card with `validation_request` says the card still waits, as a crewmate's does.
The crew is told more in one place: a hand-off and a Firstmate message to a crewmate end with the questions the person has not answered, in the app's own words, whatever the message says.
No instruction was added or changed, so the fixed context does not grow.

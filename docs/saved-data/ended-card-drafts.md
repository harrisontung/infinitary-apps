# An ended card's unsent draft

`card_drafts` keeps the rows of a card that ended and is still up,
so a resolved card has rows while its `cards.ended_json` is set (`docs/card-authoring.md`,
"Unsent picks follow you").
The step `ended-card-drafts` adds the trigger `card_drafts_ended_closed`,
which deletes them in the write that clears `ended_json`:
the captain's Close,
and a card opened anew under the same id.
`CardDrafts` stays the only writer of the rows.

`cards.ended_json` takes one addition with no migration:
`quiet` is `true` on a card kept only for what the captain entered and has not sent,
until they reply under it.

A put-off (`cards.put_off_json`) takes one addition with no migration, `stood`:
which of its kept picks were the app's own and the draft's last revision,
read when its task closes and the card stays ended for what the captain never sent.
A put-off kept before this change has none,
so every pick it holds counts as the captain's.
Its ended card still up has no rows,
so the next start puts the put-off's draft back on it (`EndedCards.restore`).

A card ended before this change has no rows and no `quiet`,
and reads as it did.
A build without the step refuses the record,
as for any step it does not know.

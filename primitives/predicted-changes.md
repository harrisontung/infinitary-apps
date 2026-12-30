# Predicted changes

A predicted change is a press the window draws as done before the first mate's computer has answered, and takes back if it was not done.

## Intended use

Make every press feel the same from any computer, however slow the link:
the window shows what the press changes within a frame,
and the first mate's computer stays the only one that decides whether it happened.
No control draws its own guess.
Each change request names what it changes in one table,
and one ledger draws the requests under way over the lists the first mate's computer last sent.

## When to use it, and when not

Use it for a press whose result the window already knows from the press alone, such as a card put aside or a reply sent.
Do not predict what only the first mate's computer can judge, such as whether a merge lands or a sign-in works: its control reads as working within a frame, and nothing is drawn as done.
Do not predict an open: what it brings forward has to be read first.
Do not keep a flag, a hidden id or a copied list in a control to make it look quicker; class its request instead.
Do not queue a press for later: out of reach, it is refused where it is made, in words.

## Owner and entry points

- The table: `CHANGE_PRESSES`, `NOT_YET_MOVED` and `unclassedChanges` in [`../src/shared/changePresses.ts`](../src/shared/changePresses.ts), keyed by the contract's change channels.
- What a card press draws and what shows it was done: `foldCards` and `cardEvidence` in [`../src/shared/intents.ts`](../src/shared/intents.ts), which the phones replay from the same fixture.
- The door:
  `createChangeDoor` in [`../src/preload/changeDoor.ts`](../src/preload/changeDoor.ts),
  which `createApi` puts under every request the desktop window and the browser page make,
  and which tells the page of each change before it leaves and once it is answered (`changes.follow`).
- The ledger: `stepLedger`, `drawnCards` and `drawnThread` in [`../src/renderer/src/app/pressLedger.ts`](../src/renderer/src/app/pressLedger.ts), pure.
- The pressed cards' pages: `selectSlots` in [`../src/renderer/src/cards/stageSlots.ts`](../src/renderer/src/cards/stageSlots.ts), given `pressedAway` from the ledger.
- The window's lists: `predictionSlice`, `sendPress` and `pressTogether` in [`../src/renderer/src/app/predictedCards.ts`](../src/renderer/src/app/predictedCards.ts).

One writer: `predictedCards.ts` alone writes the drawn cards and threads.
Code that needs what the first mate's computer really holds reads `homeCardsOf` or `homeThreadOf`.

## Operations and lifecycle

A press is `sent`, then `accepted`, `refused` or `lost`:

- **Sent**: drawn over the last list, in the order made.
- **Accepted**: it stays drawn until a list shows it, or for 15 seconds (`PRESS_WAIT_MS`), then goes with nothing said.
- **Refused**, by an error or by a `{ refusal }` or `{ ok: false }` inside the answer:
  it goes at once,
  the card is back in its place with the words of the refusal,
  and in front unless the person has pressed something since.
  Its body never left: the stage keeps a pressed card's page alive, unseen,
  so the body that asked hears the refusal and has lost nothing its script held.
  Only the two pressed last are kept once they have left (`WAITING_LIMIT`),
  since the app serves few scripted pages at once;
  an older one comes back as a fresh page, with the same words of the refusal.
- **Lost**, when the connection went and the press's own answer never came:
  at the drop,
  or once the link is back for a reply, a button or a Got it,
  since the link then asks what became of it (`docs/connection.md`, "A message whose answer was lost").
  It stays drawn until a list asked for after that says whether it was done, or ends quietly when a list had shown it already.
  One lost while such a list is being read gets the next, asked for as soon as that one is in.
  One that was not brings the card or the words back with "Could not confirm the change", and is never sent again.

A list that shows the change, or a card that changed or left meanwhile, ends the press quietly.
Presses on one card's place settle in the order made, and so do the replies in one thread and the sightings of one card.
Several presses made as one, such as putting every card aside, are drawn in one move (`pressTogether`).

### Classing a change

A change request that joins the contract needs a row in `CHANGE_PRESSES`, or `pnpm check` fails.
Pick the first that is true:

1. `at-press`: the request alone says what changes on screen.
   Give the function that reads the change from the request, and add its fold and evidence to `src/shared/intents.ts` when no kind there fits.
2. `working`: only the first mate's computer can say what comes of it.
   Say why, and make its control read as working.
3. `nothing`: the person changed nothing they are looking at.
   Say why.

`NOT_YET_MOVED` names the requests whose presses still wait for their answer; it only shrinks.

## Authority

The ledger grants and decides nothing.
A drawn press is never read as consent, as a merge or as a saved answer: those are the first mate's computer's own records.
What a request may do, and to whom it answers, stays with its owner.

## Compositions

- Cards: put aside, bring back, Got it, close, a card's buttons, Merge included, a reply and a sighting ([cards-and-consent.md](cards-and-consent.md)).
- A window on another computer and the page in a browser take the same path as the first mate's own window ([the view](../docs/view.md), [the browser door](../docs/browser-door.md)).
- The phones keep a ledger of their own with the same rules ([the iPhone app](../docs/ios.md), "Changes show at the tap").

## Failure and recovery

A press that was not made says so where it was made:
on its card,
under its reply with the words back in the field,
or in a line above the message box when its card is not on the stage.
Those words go as the card is pressed again or replied to.
A button in a card's own body hears its refusal too,
and after a lost answer it hears nothing until a list says whether the press was made.
The card overlay leaves with its last card only once that card's press is settled,
since nothing else would show the refusal.
A lost answer that no list settles is asked about again every 15 seconds while the first mate's computer is in reach, so no press waits for good.
An older list still on its way when a newer reading overtook it can draw a card as it was for the moment until the lists behind it land.
Closing the window drops the ledger: the next one draws the lists as they are.

## Uses

- The card stage and the list of open cards, by mouse, by key, from the call's voice and from a card's own page.
- The card panel over other apps, and a card's thread.

## Checks

- [`../src/shared/changePresses.test.ts`](../src/shared/changePresses.test.ts): every change request a window can send has a class or is named as not yet moved.
- [`../src/renderer/src/app/pressLedger.bounded.test.ts`](../src/renderer/src/app/pressLedger.bounded.test.ts):
  every order of one or two presses on two cards,
  their answers,
  lists and one drop of the link,
  with what the link asks once it is back,
  over the real ledger,
  and what the window says of each once all has landed.
- [`../src/renderer/src/app/predictedCards.test.ts`](../src/renderer/src/app/predictedCards.test.ts): where a refused or unconfirmed press leaves its card and words.
- [`../src/renderer/src/cards/stageSlots.test.ts`](../src/renderer/src/cards/stageSlots.test.ts) and [`../tests/browser/card-refusal-same-body.test.tsx`](../tests/browser/card-refusal-same-body.test.tsx):
  a card pressed away comes back as the same page when refused.
- [`../src/preload/changeDoor.test.ts`](../src/preload/changeDoor.test.ts): what the page hears of each request, and in what order.
- [`../tests/e2e/card-presses.spec.ts`](../tests/e2e/card-presses.spec.ts):
  two apps over a held and cut link,
  and with the first mate's computer closed;
  [`../tests/e2e/browser-door.spec.ts`](../tests/e2e/browser-door.spec.ts):
  the same in a browser.

## Where the detail lives

- [The view](../docs/view.md): "Reaching the other Mac" and "Out of reach in the window".
- [The connection](../docs/connection.md): "Catching up", which order lists arrive in.

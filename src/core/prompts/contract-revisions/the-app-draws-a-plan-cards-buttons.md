# The app draws a plan card's buttons

INF-25010, part one-row of INF-24993's approved plan.
The captain, on a plan card with no Critique and no settings menu: "feels like we have too many variants for how a plan card's buttons are rendered. they should be made consistent!"
Each planner wrote its own buttons, and the app guessed from them whether the card was a plan.
Now the card's declared parts and steps say so, and the app draws one row on every plan card (`src/core/orchestrator/planCards.ts`).

What the first mate and every planner are now told, each rule in its one home:

- In `HANDOFF`: a card that declares parts, or `required_actions` alone on a planning task, is a plan card and is given no actions; the app draws its buttons and their words.
- In `CARD_MECHANICS`: a decision gives 2 or 3 actions, a plan card none.
- In `CARD_AUTHORING`: a runbook's button names give way on a plan card.

Buttons a planner still writes are replaced and the emit's answer says so once.
A plan card that also declares an effect or a consent is refused, and so is a planning task's card with buttons that declares nothing of what it is; each refusal names what passes.

Token cost: about 30 tokens more in a planner's answer-shape section and the first mate's plans guide, about 10 more in the fixed context, and about 30 fewer in the `actions` parameter.

Served sentences altered (`node scripts/served-sentences.ts`), each with its mark:

1. Before: "A read-only planner defaults a product change to "Approve and build" and an operation to "Start the next step", beside "Save and defer" and "Abandon", with changes by reply."
   After: "A card that declares parts, or required_actions alone on a planning task, is a plan card: give it no actions. The app draws its buttons and their words: "Save and defer", which puts this same task back in the backlog with its card and picks, "Abandon", Critique, and "Approve and build", or "Start the next step" when no part ships a change. A finer choice is a question in the body, and changes come by reply."
   Mark: changed - the app chooses the buttons, so the planner no longer does.
2. Before: "Give Save and defer until {"kind": "word", "backlog": true}, which puts this same task back in the backlog with its card and picks."
   After: gone.
   Mark: dropped - the app sets it; what the save does is said in 1.
3. Before: "A decision gives 2 or 3 actions and marks exactly one default, the step you would take; every action closes the card, and changes come by reply, never a revise button."
   After: "A decision gives 2 or 3 actions, a plan card none, and marks exactly one default, the step you would take; every action closes the card, and changes come by reply, never a revise button."
   Mark: changed.
4. Before: "A runbook's card voice, length, layout, opening and button names override core guidance too, within the fixed card shape."
   After: "A runbook's card voice, length, layout, opening and button names, a plan card's excepted, override core guidance too, within the fixed card shape."
   Mark: changed.
5. Before: "word with backlog true, on a plan's Save and defer alone, puts its task back in the backlog, whose start brings the card back."
   After: gone.
   Mark: dropped - no author sets it on an action now.

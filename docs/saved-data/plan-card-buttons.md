# A plan card's buttons

The app draws a plan card's buttons (`src/core/orchestrator/planCards.ts`), so a saved card's `actions` may hold two host-only fields.
`off` is `critique-running` on Critique while a critique runs; `menuOff` is `no-crewmate` on the approval of a plan of steps alone, in place of `builds`.
Both are optional and read leniently: a value a build does not know reads as absent, and a build from before them drops them, so the button draws as usual.
A card saved before the app drew these buttons is redrawn once when the app starts, from the parts and steps its task kept (`redrawPlanCards`), with its picks, place, thread and version kept.
Settings picked on its approval are kept under that button's id, so the redraw moves them to the app's `approve` (`followApproval`), and so does a saved plan that comes back (`onApproval`).
A plan whose task kept neither, from before parts were declared, keeps the buttons its author gave it, its Critique redrawn as before.
A plan card's kept version no longer counts its buttons, so the first redraw carries a finished critique's version over rather than reading the card as revised.
An older build that opens a redrawn card reads the same action shapes it always did: `until`, `declines`, `default`, `critique` and `builds`.

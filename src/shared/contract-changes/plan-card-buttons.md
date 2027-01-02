Adds the two states the app draws dimmed on a plan card's own buttons (`src/core/orchestrator/planCards.ts`).
A card's action gains the optional `off`, a closed reason its press does nothing now, set only by the host: `critique-running` on Critique while a critique runs, where the button left the card before.
It gains the optional `menuOff`, a closed reason the approval's settings menu has nothing to open while its press works: `no-crewmate` on a plan of steps for the person alone, in place of `builds`.
A window or phone that does not read `off` draws Critique as usual and its press does nothing, since the home starts no second critique; one that does not read `menuOff` draws the plain button.
A reason a reader does not know reads as absent, so a later one never costs it the card.

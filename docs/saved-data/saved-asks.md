# Saved asks

The `firstmate-saved-asks` setting holds the first mate's asks that the app answered and has not finished carrying out (`docs/firstmate-runaway-hardening.md`, "A command that saves first").
It is one list in the order the asks were given; `savedAskSchema` (`src/core/orchestrator/savedAskRecord.ts`) is the format of each, and `SavedAsks` is its one writer.

An ask carries the command and its parameters, the task or the project it is for, what its turn held, which is its authority when it runs, and when it was given.
`took` names what its effect was made on.
It is written in the same write as the effect, and an ask that holds it never runs again.

An entry that does not parse reads as none and hides no other.
A record with no such setting holds no saved ask, so no migration comes with it.
An older build leaves the setting alone and carries nothing out of it: an ask saved before going back to one waits there until a build that reads it starts.

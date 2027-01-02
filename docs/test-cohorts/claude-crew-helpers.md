# A Claude crewmate's helpers

`src/core/claude/claudeCrewHelpers.integration.test.ts` runs in the integration cohort with a budget of 16 s a case (its slowest case on a Mac was 3.1 s).
It starts the SDK's own client, boxed, or the one `INFINITARY_CLAUDE_CLI` names, and has a crewmate start each type of helper against a local stub API.

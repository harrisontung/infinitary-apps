# A harness's work ends with its case

Repo rule: this is how this repository's test harnesses end, and no app behavior reads it.

A test file's scratch folders are removed after its last case (`tests/helpers/scratchDirCleanup.ts`), and the run fails naming any folder still there at its end.
A write that lands after that removal makes the folder again, so every test passes and the run fails.
So a shared harness waits for the work the core started without waiting for it (`docs/background-work.md`) as each case ends, and no case adds a wait:

- The crew harness (`tests/helpers/crewHarness.ts`) registers the wait with Vitest's `onTestFinished`, for the supervisor `setup` makes and for one `reboot` makes.
  A task's record reads closed before its copy is parked, and the park makes the pool's folder under the app folder.
- The first mate harness (`tests/helpers/firstmateHarness.ts`) shuts its first mate down, which stops a conversation still opening and waits for it, and then waits the same way.
  A crewmate's report wakes the first mate, whose conversation opens in the background and makes folders under the app folder.
- `tests/helpers/bootedCore.ts` waits before each case, before its `startCore` hands a core over, and as each case ends.

A case that reads what a close left, such as the pool, waits for it inside the case with `closedCopiesParked` (`tests/helpers/crewHarnessGit.ts`).

`tests/helpers/crewHarness.end.git.test.ts` and `tests/helpers/firstmateHarness.end.test.ts` hold both.

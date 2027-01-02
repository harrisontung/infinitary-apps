# Background work

App change, and the harness parts are a repo rule: how the core starts work without waiting for it, and how anything knows that work has ended.

`src/core/background.ts` is the one owner.
A piece of work that nothing awaits is started there under a name, its promise is kept until it ends, and the owner answers once all of it has ended.

- `background.start(name, work)` starts a piece and keeps it.
  A failure nobody handles stays an unhandled rejection, as a bare `void` leaves it.
- `background.keep(name, work)` does the same for work whose caller also reads the answer, and the failure is the caller's.
- `settled()` answers once no piece is running, those a piece began as it ended included.
- `begunSettled()` answers once the pieces begun before the call have ended, and a later one holds nothing.
- `new BackgroundWork(background)` makes a group with its own `settled`, such as git's clean-ups (`src/core/workspace/git.ts`), whose pieces the process's owner holds too.
- `runsWithTheApp(name, work)` is for work meant to run as long as the app, such as a watch.
  Nothing waits for it, so whoever starts it stops it.

The name says what the piece does in lowercase words joined by hyphens, such as `park-working-copy`, since a wait that gives up names it.

## What waits

- Starting the app and its everyday work wait for none of it.
- A quit waits for what the start itself began, the group `startWork` in `src/core/services.ts`, for at most `QUIT_SEND_MS` (`withinQuit`).
  The reads of each project's folder and address are `background` pieces of their own, which the quit does not wait for.
- `tests/helpers/bootedCore.ts`, the crew harness and the first mate harness wait for every piece (`tests/helpers/backgroundEnds.ts`).
  The booted core's `startCore` waits before it hands the core over, and all three wait when a case ends.
  After 20 seconds, counted as the other limits of a test are (`tests/helpers/budgets.ts`), the wait fails the case, naming what had not ended.

A case about the overlap itself calls `overlapsBackgroundWork("why")`, which turns the wait off for that case, or for the whole file when called outside one.
A test that boots the core imports `startCore` from `tests/helpers/bootedCore.ts`, and a case adds a wait of its own only for work the owner does not hold.

## A new start

`node scripts/background-starts.ts`,
part of `pnpm check` and `pnpm check:quick`,
refuses a change that adds to `src/core` a bare `void call()`,
a promise chain nobody takes,
or a plain `call();` of a function that its own file shows to answer a promise.
That is one declared `async` or typed to return a `Promise`, a method of the same class included.
It reads each file alone, so it does not see a plain call of a function from another file or of another object's method, nor a promise a callback hands to a caller that drops it.
The starts from before the owner are its list, read from the base's code, so the list only shrinks: `--list` prints what is left by file.
Each is matched by what it calls, and a function without a name by its own code.
So a new start can still take the place of one that went when it makes the same call, or when both start a function without a name in the same file.
Moving one is a plain move with no change in behavior: the same call, in the same place, started through the owner.
Name work that never ends with `runsWithTheApp`, since a harness would wait for it until its limit.

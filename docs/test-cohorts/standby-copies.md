# The budgets of a standby copy's file tests

These rows belong to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/standby/keeperClones.integration.test.ts` | a Mac's own disk: APFS's count of the bytes no clone shares, read through koffi; runs on a Mac only | 5 s default |
| `src/core/standby/keeper.bounded.test.ts` | real files in scratch work folders: 576 full copies after one given up, each a few small files | 60 s for that case (Mac 2.4 s) |
| `src/core/standby/letGo.bounded.test.ts` | real SQLite and thousands of kept files in scratch folders: 2,000 database changes and 100,000 file changes let go, and every order of up to 3 steps with two copies | 60 s each case (slowest case 8.8 to 9.0 s on Linux) |
| `src/core/standby/unread.bounded.test.ts` | real SQLite and files in scratch folders, some refused: every order of three steps for four kinds of file, each with a full copy as the home starts anew and while it runs | 175 s (Mac 34.7 s) |
| `src/core/standby/unreadClone.integration.test.ts` | a Mac's own disk and its file watch, which tells of each clone; runs on a Mac only | 30 s |

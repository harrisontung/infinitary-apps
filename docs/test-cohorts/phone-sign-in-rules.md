# The two rules of a phone's sign-ins

`tests/phone-sign-in-rules.bounded.test.ts` runs every order of two sign-ins' events through the real code, in memory.
Its case with both sign-ins on the home tries 519,780 orders and has a budget of 755 s: its fastest run was 150 s on Linux and 92 s on a Mac.
Each case with a sign-in on a work computer has 65 s, from a fastest run of 12.7 s on a Mac and 5.7 s on Linux.
It keeps a digest of each standing rather than its text and lets its memory go between batches, as `docs/test-cohorts/long-tests-close-databases.md` says: with the text kept it held 2.5 GiB.

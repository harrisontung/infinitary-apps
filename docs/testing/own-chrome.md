# The own Chrome check on request

`installed-browser-policy.yml`'s `own-chrome` job runs `src/main/host/ownChrome/ownChrome.integration.test.ts` and `tests/e2e/own-chrome-joined.spec.ts` on GitHub's hosted `ubuntu-24.04` and `windows-2025` (`docs/task-browser.md`,
"The person's own Chrome"),
side by side.
The first holds the engine and the extension without the app's windows; the second starts the app, turns the switch on in Settings, and answers its cards with the extension joined.
It starts Chrome for Testing,
at the version Playwright installs,
in a throwaway profile with its windows drawn, the extension built from the source and the built app's own `chrome-relay`,
since Google's own Chrome loads no extension from a folder.
On Windows Chrome reads the relay's place from the account's own registry, which the test writes and takes away, so it never runs on a fleet computer or a person's PC.
A task whose change edits `src/chromeExtension/`,
`src/main/host/ownChrome/`,
`src/shared/ownChrome/` or a page script (`src/main/host/namedScripts.ts`,
`src/main/host/pageScripts.ts`,
`src/main/host/pageChoose.ts`,
`src/main/host/pageGuard.ts`,
`src/main/host/pageLeaving.ts`) requests the workflow (`docs/testing.md`,
"The installed browser policy check on request"),
once at its final version.
So does one that changes Electron's version:
on Windows the relay depends on the two bytes Electron writes as it starts (`chromeRelay.ts`),
and only that run sees them.

On a Mac, both run from a working copy, and run nothing without the program's path:

```sh
pnpm exec playwright install --no-shell chromium
INFINITARY_TEST_OWN_CHROME="<the path chromium.executablePath() gives>" pnpm exec vitest run src/main/host/ownChrome/ownChrome.integration.test.ts
pnpm build
INFINITARY_TEST_OWN_CHROME="<the same path>" pnpm exec playwright test tests/e2e/own-chrome-joined.spec.ts --no-deps
```

`INFINITARY_TEST_OWN_CHROME_APP="$PWD"` has Chrome start the built app's own relay (`pnpm build` first); without it the same relay runs in Node.
`INFINITARY_TEST_OWN_CHROME_WINDOW=1` draws its windows, and needs the display awake: Chrome draws nothing for a picture while it sleeps.
The case that puts the window away checks that Chrome did, where a window is drawn.
So the Linux job starts a window manager on its screen (`openbox`): without one, no window can be put away.
Chrome opens no second profile without a window, so both files' steps with two profiles run only with it.

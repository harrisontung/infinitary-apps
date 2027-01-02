# The own Chrome check on request

`installed-browser-policy.yml`'s `own-chrome` job runs `src/main/host/ownChrome/ownChrome.integration.test.ts` on GitHub's hosted `ubuntu-24.04` and `windows-2025` (`docs/task-browser.md`,
"The person's own Chrome"),
side by side.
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

On a Mac, the same file runs from a working copy, and skips without the program's path:

```sh
pnpm exec playwright install --no-shell chromium
INFINITARY_TEST_OWN_CHROME="<the path chromium.executablePath() gives>" pnpm exec vitest run src/main/host/ownChrome/ownChrome.integration.test.ts
```

`INFINITARY_TEST_OWN_CHROME_APP="$PWD"` has Chrome start the built app's own relay (`pnpm build` first); without it the same relay runs in Node.
`INFINITARY_TEST_OWN_CHROME_WINDOW=1` draws its windows, and needs the display awake: Chrome draws nothing for a picture while it sleeps.

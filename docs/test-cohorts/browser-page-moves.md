# Tests of where a browser page's own loads go

`src/main/host/chrome/chromeEngine.pageMoves.integration.test.ts` starts the installed Google Chrome on its private pipe with the real connection guard,
against a local site on two names of this computer.
It is skipped where Chrome is not installed or may not start (`docs/testing/installed-browsers.md`), and is a probe.
One Chrome goes nine ways in turn in each of its first two cases, and to three files twice in its third.
Its budget is 60 s (Linux 10.1 s).

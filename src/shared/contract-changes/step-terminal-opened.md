The home sends `inf:computer:terminal-step-start` in place of the inf:computer:terminal-step order to a computer that runs work and lists this change: it answers `opened` once the step's own script started in a terminal there, or why none did, and a start asked again for the same run opens no second terminal.
`inf:computer:terminal-step-ended` then answers how that run ended, however long it takes, and `unknown` for a run that computer does not hold.
A computer that does not list this change gets the one order as before, and the step's thread says it was asked to open the step, never that a terminal opened.
A captain action can carry `lastRun`, how the step's last run ended, where and when, with the last lines it printed, and its outstanding run can carry `held` or `changed`; older readers ignore all three.
A window that lists this change gets both Run again buttons of a step that goes on after its command, where Run in Terminal would open, and draws the one its page can use; the press of the one that opens a terminal carries `again`.
A step's outstanding run carries `at`, when it was started, which `lastRun` keeps; for a run without it, `lastRun` carries when its end was heard.

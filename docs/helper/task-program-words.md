# A task program's words on Linux

A program the app starts for a task in a group of its own ([helper.md](../helper.md),
"Task programs in groups of their own") receives exactly the words it was given,
`${name}`,
`$$` and a leading `$` included.

From systemd 258, `systemd-run --scope` replaces those in a program's words by default, before the program sees them.
A crewmate's `dir=build/; rm -rf -- ./${dir}*` then reaches its shell as `rm -rf -- ./*`, and the command still exits 0 (#4009).

- **The option.**
  Each scope starts with `--expand-environment=no` (`scopeArgs`,
  `src/core/crewGroups.ts`),
  so every caller of `asTaskProgram` gets it. systemd takes it from 254;
  an older one refuses it and leaves a scope's words alone,
  so there the scopes start without it.
- **The startup check.**
  One test scope prints words of each form systemd replaces (`probeScope`).
  The app tries the options a systemd may take, newest first, and keeps the first set whose words come back unchanged.
  When a scope starts with its words changed and no set brings them back unchanged,
  the groups stay off and the app logs `[crew-groups] off: words-changed`:
  programs then start with their higher score alone,
  without the crew's memory ceiling.
- **Two copies at once.**
  Each test scope has a unit name of its own, so two copies of the app that start together for one person do not refuse each other's.

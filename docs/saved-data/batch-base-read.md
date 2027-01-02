# What a waiting change was read as built on

Each change in a project's batch line (`repos.batch_json`) keeps in optional `baseRead` that what its version sits on was read from its branch,
and which other tasks' work it held then (`batchChangeSchema`, `src/shared/batches.ts`;
`docs/forge.md`,
"What a waiting change is built on").
A line an earlier build saved has none, so its changes are read on the next pass.
An older build's schema strips the field on read and reads each branch as it combines, as before.
The text is compared as it is, so a build that writes it in another way reads each change once more.
No database migration or saved-data format revision is needed.

# What a waiting change was read as built on

A change in a project's batch line adds optional `baseRead` (`batchChangeSchema`, `src/shared/batches.ts`): that what its version is built on was read from its branch, and the other tasks' work it held then.
An older side ignores it and shows the change as before.

# The note of a task's own copy

Beside the folder of working copies,
`copy-notes/<task>.json` is a note of each task's copy (`markCopy`,
`src/core/workspace/copyNote.ts`):
the task,
and the number and birth time of the copy's `.git`.
It is read when the folder has no mark, or git can no longer read it, as once its project's folder is gone (`docs/task-record.md`, "Only the task's own copy goes").
The removal of the copy removes it.
A cleanup that leaves another folder there keeps it, since the note is what tells that folder from the task's copy at the next cleanup.

A copy made before the note has none, and neither does a copy the computer's own service handed over to the first mate's app there: with its project gone, such a copy is left and said so.
An older build never reads the note.

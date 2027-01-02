A started work task's row and `task_changed` may carry `crewMove` while its move to another computer waits or its work crosses: `from` and `to` by id, and `state`, `waiting` or `moving`.
An end is a device id, `this-mac` for the first mate's own computer, or a cloud sandbox provider's id after `cloud:`.
On `task_changed` it is null for a work task with no such move, so a move's end arrives with the placement beside it: the destination when it landed, where it was when it did not.
Its names stay in `computerMove`.

An app from before ignores it and shows the crewmate jump to the other group as the task lands, as it did.
A home from before sends none, so no move is drawn.
An app that does not know an end draws no move.

`inf:standby:full` and `inf:standby:apply` take an optional `unread`: how many places of the record the copy lacks since the home could not read them, and the first 20 by name.
`inf:standby:full` also takes an optional `keep`, the places whose own version the computer carries over into the new copy.
`inf:copy:where`, each copy's line in `inf:standby:views`, a move's manifest and the offer to take over carry the same optional `unread`.
A computer without the change ignores them: it drops its own version of such a file at a full copy and cannot name it in a takeover, while the home goes on naming it and never reads that copy in sync.
A home without the change sends none, and its copies name nothing, as before.

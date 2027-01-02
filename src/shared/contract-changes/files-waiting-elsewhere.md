# A card says a file waits on another device

A window tells its first mate how many pictures and files wait in each card's reply field there, with the change request `inf:cards:waiting`.
The request holds one list: the pages the connection speaks for, each with the id it gave itself as it loaded and its cards' counts, never a name or a byte.
A computer's program asks it for all its windows at each change and again at each welcome, an empty list included, and a browser asks it for its own page.
The first mate keeps the newest list of each connection, and the list its device said last once that device drops.
Adds the optional `waiting` to a card's draft (`CardDraft`): one entry per page where something waits for the card, with its device's id, null for the first mate's own computer, its name, the counts, and `heardAt`, when that device was last in reach, absent while it is in reach.
A window shows one line above the card's field for each device whose files it does not hold.
A card whose draft holds nothing else comes at revision 0 with `waiting`, which is empty once nothing waits any more.
The home sends drafts without `waiting` to a client whose hello does not list this change, and sends it no draft that holds nothing else, since an older window reads a draft strictly; that window shows no line, as before.
A window does not ask `inf:cards:waiting` of a home that does not list this change.

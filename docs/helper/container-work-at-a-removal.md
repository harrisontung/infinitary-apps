# A container's work at a removal

A removal (`docs/helper.md`, "Removed") ends each task's container before it judges that task's working copy,
and only once the container's work is in that copy (`endEveryContainer`),
so work that only the container held counts as unmerged work.
The scripts that bring it out ship with the app,
so every caller says where they are (`shippedIn`).

- One that holds a file git there cannot read,
  a repository of its own,
  or both,
  stays, stopped (`docs/worker-environments.md`, "The copy inside").
  The next removal starts it and asks it again,
  so one a person took that out of goes then.
- One whose app does not answer,
  or whose work could not be read for another reason,
  stays for the next try.

A reading makes the working copy what the container holds, so it would replace what a person did there since.
Terminal, and a task's close before it, send them to that folder.
So how the folder then stands is kept (`stood` in `environment.json`),
by the close or the start of the app that hears what the container stays for,
and by a removal for each container that stays:
its files, what is staged, its checkout, branches, tags and saved work.
Once any of that differs, nothing reads that container, no removal, no start of the app and no look at the task's work.
Its files and the folder stay as they are, whether it was asked before or not,
and Terminal names both again, with what the container was last known to hold.
The same holds for a container that said what it stays for with no word of how the folder stood then,
as an earlier version left it, or where that could not be kept:
nobody can tell then whether a person worked there, so a removal does not take the folder as it is for how it was left.
One that no try could read yet leaves the removal unfinished.
The next try reads the container once the folder stands as it did, or is gone.
A person who needs nothing more in the container removes it in its own app,
and the next removal judges the folder alone.
What git ignores in the folder, and Finder's own note there, count for nothing here.
A container left alone like this is stopped once its app answers, also one a person started by hand.

With each that stays,
the record that names it (`environment.json`),
its working copy, that copy's notes and what it is a clone of stay too,
since a later try destroys a container no record names, unread.
While the tasks' folder, or the app's own list of what it ran containers in, cannot be listed,
nobody can tell which containers stay:
none ends, every record, working copy and clone stays,
and the next try asks again.

A working copy whose folder is gone is made again for the work the container holds (`docs/worker-environments.md`, "The clone's folder is gone").

Terminal names the container as its own app lists it, what it holds and that folder,
or says that the folder is gone,
and `remove --from-home` counts the folder in `kept`.
A removal in the background says this where nobody reads it,
so `status` says it too, from the records that stay (`containersKept`).
A container that shares this computer's folders holds no work they lack,
so nothing stays for it.

`src/core/helper/cleanUpContainers.integration.test.ts` tries the removal again for every kind of work a container can hold,
with its working copy there or gone,
after every answer at which its app stops,
and reads `status` after each.
It does the same with a container a person took all that out of while it was stopped.
It also edits, commits, stages and stashes in the folder that stayed,
beside a container that a removal asked, one that no try could read yet, one that stayed when its task closed and one of those as an earlier version left it, each running again.
It then removes the computer, also with an app that answers only at the second try,
starts the app, looks at the task's work,
and finds the folder untouched and the container stopped with all it held.

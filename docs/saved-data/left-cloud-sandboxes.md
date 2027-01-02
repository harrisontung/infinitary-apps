# What a task keeps of a sandbox or container that stays

`home` in the `environment.json` of a task at a provider says that the files and commits a reading carries are on the computer (`docs/worker-environments.md`, "Cloud sandboxes").
Its value is what a move off the sandbox reads (`docs/helper/off-a-cloud-sandbox.md`), and a close or the removal of its account:

- `submodules`: the submodules to check out again here.
- `stays`: why a move must leave the work there, where the sandbox holds something no reading carries.
- `repositories`: the folders of the repositories and submodules whose work would go with the sandbox, none when there are none.
  A close or the account's removal keeps the sandbox for them.
  A record from before this list has none, so each of the two asks the sandbox first.
- `true` alone: the sandbox was not asked, as in every record from before this answer, so a move, a close and the account's removal ask it first.

A build from before the answer reads each of these as yes, which is all it asks of `home`.

`aside` in the same file says why a container or virtual machine on the person's own computer stayed after its task closed (`docs/worker-environments.md`, "The copy inside"):

- `unread`: the files git there has no right to read.
- `repositories`: the folders, as in `home`, empty beside `unread` where there are none.

It is written as the container stops, so that no later start of the app starts it to hear the same.
It goes once the container runs for its task again, once a removal of the computer starts it to ask it again, or once it is destroyed.
A computer its home removed keeps the file with the container (`docs/helper/container-work-at-a-removal.md`).
It is not `home`, which a build from before `aside` reads as yes for any task: that build would destroy the container with the files it stayed for.
Such a build passes `aside` over, so it starts the container and asks it, and keeps it for unread files as it always did.
A container it worked in and that stopped since can carry an `aside` from before that work, which only ever keeps the container.

`stood` in the same file is one word for how the task's folder on the computer stood when a close or a removal left it to a person beside a container that stays (`standingOf`).
While the folder stands otherwise, nothing reads the container, since that would replace what the person did there.
It goes once the container runs for its task again.
An `aside` with no `stood`, from a build before it or where the folder could not be judged, counts as a folder that stands otherwise, and no removal writes `stood` beside it.
A build from before `stood` passes it over, so that build reads the container over the folder as it always did.

`environment-left.json` is the same record of a sandbox its task has left, renamed from `environment.json` once the task's record says that it runs on the computer.
It stays until the provider has deleted the sandbox.
A build from before it does not read it: the sandbox stops by its lease, and that build deletes it at its first start after the task closed.
Its work is on the computer by then, so nothing is lost.

Only `TaskEnvironments` writes either file, and no migration adds them.

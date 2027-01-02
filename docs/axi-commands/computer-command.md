# The computer command

`infinitary-computer-axi` (`src/core/axi/computerCommands.ts`) uses one app on the Mac the task runs on (`docs/computer-use.md`); every decision stays `ComputerUse`'s.

| Command | What it does |
| --- | --- |
| `infinitary-computer-axi` | Home: the app this task has open; reads a kept answer. |
| `apps` | This computer's apps, with whether the person allows each for this task. |
| `open <app> --reason '<why>'` | Open one app by its name or id behind the person's windows, and hold it for this task. |
| `windows` | The app's windows with their numbers, which `--window <n>` takes on every command below. |
| `snapshot [--find '<words>']` | A window as an outline whose controls have refs, such as `[g1:e5]`. |
| `screenshot --reason '<why>'` | One window's picture, into the evidence folder. |
| `click <@ref \| x,y> [--double \| --right]`, `hover <x,y>`, `drag <x,y> <x,y>`, `scroll <direction> [<@ref \| x,y>] [--amount <n>]` | Pointer input; a point is in the window's latest picture. |
| `fill <@ref> '<text>'`, `type '<text>' [--into <@ref>]`, `press <keys> [<@ref>]` | Text and keys. |
| `menu '<menu>' '<item>' ...` | An item of the app's own menus. |
| `wait <seconds> [--text '<words>']` | Wait up to 30 seconds, or until the window shows some words. |
| `front --reason '<why>'` | Bring the window forward and take the pointer and keyboard, when the app refuses an action behind other windows. |
| `close`, `stop` | Let the app go once what runs is done, or end computer use at once. |

A refusal exits 1 with `REFUSED`, one of the organization's with `POLICY_LOCKED`, and an action whose outcome nobody knows with `OUTCOME_UNKNOWN`; a malformed ask exits 2.
An action may outlast its command, so its answer is kept for the next one as a copy's is.
`stop` never waits for what still runs, and its own answer names an action it cut off; an action that finished unread is read back first.
While the organization's policy has computer use off, every task hears `POLICY_LOCKED`, and what was read before is not handed out.
Only a task on this Mac that the person allowed computer use is given it, and nothing in the app asks for that yet.
It has no Windows `.cmd` launcher.

# The network's use

Every resource reading from a sampler's second on carries `network`:
how fast this computer receives and sends, in bytes a second since the reading before.
It counts the computer's own network ports, so loopback, tunnels and the links of virtual machines and containers add nothing of their own.
No system needs an administrator for it.
Absent is unknown, never 0, and costs the rest of the reading nothing.

No system tells how fast the link to the internet is, only how fast the port is, which is mostly far faster.
So `network.link` says what a share of the link is measured against:
what the computer received while answers came late for a whole minute and one task or other program there took at least half of it and at least 256 KB a second throughout, when the link was full.
Late answers alone show nothing of it, since another device on the same network may fill the link.
A higher speed once seen stays.
Until that was seen there is no `link`, and the share is unknown.
It is forgotten when the computer's own addresses change, or when it receives over a quarter more than that (`PAST_KNOWN`, `src/core/placed/networkWatch.ts`).
Traffic to another computer on the same network goes through the same port and counts like any other.

## How each system tells it

| | Received and sent | By program | How late answers are |
| --- | --- | --- | --- |
| macOS | the `en` ports' own counts | every program's, TCP and UDP | the kernel's times for each connection |
| Linux | `/proc/net/dev`, ports with hardware behind them | TCP, programs of the app's own account (`ss`) | the kernel's times for the same connections |
| Windows | the hardware interfaces (`GetIfTable2`) | only what a paced download's relay carried | only what that relay timed |

macOS tells it through a framework Apple does not document, which `nettop` reads too.
So one lasting program makes the reads (`infinitary-network-use`,
`scripts/network-use.c`),
started,
waited for,
ended and started again as the one that reads the graphics chip is ([graphics-use.md](graphics-use.md);
`SystemReader`,
`src/core/placed/systemReader.ts`).
A fault there costs one reading its network figure, never the app.
It ships in the app's `load-bin`, and `scripts/verify-app.sh` refuses an app without it.
An ordinary account gets each port's count within 4 GB, where it starts again from 0, so the program adds up what passed between its lines.

Linux reads files and starts `ss` once a reading.
A computer without `ss` still tells what it receives and sends, and names no program.
A virtual computer's second card, which hands its traffic to the first, counts there alone, and a container has no hardware, so the link its default route leaves by stands in.

Windows gives another program's traffic to administrators only.
So a relay writes what it carried and how late its timing connection came back to `relay-<process number>` in the folder it hears presence in,
every second,
and takes the file away at its end (`tailscale-helper/pace/presence.go`;
`src/core/placed/relayWords.ts`).
A word over six seconds old, or not whole, tells nothing.
Every other program there is unknown, never 0.

## A download that fills the link

A task fills the link of a computer when three things hold for a whole minute (`src/core/placed/linkStretch.ts`):

- Someone uses the computer.
  Only its own word that nobody is there counts against it,
  the word a paced download follows ([../paced-downloads.md](../paced-downloads.md),
  "Whether someone is there"),
  so a Linux computer,
  which cannot tell,
  counts as in use.
- Answers come at least 100 ms slower than their quiet time (`LATE_MS`), or get lost.
- The task takes at least half of what arrives (`TASK_PART`),
  over the minute and in every ten seconds of it (`PIECE_MS`), counted in whole readings, so a piece can be a reading longer.
  Over the minute alone, a few seconds' burst outweighs a minute in which answers came late and almost nothing arrived.

More must arrive than leave, since an upload fills the other way, and the task must take at least 256 KB a second (`LEAST_SPEED`) in the same way, which a paced download never goes under.
The minute adds up as the graphics chip's does ([../heavy-runs.md](../heavy-runs.md), "A run that fills the graphics chip"): a reading that misses a fact neither adds nor starts again.
Once ten seconds pass without a whole one, though, the minute starts over and nobody is named, since the download may have ended meanwhile.

A place's quiet time is the least any answer from it took, and only connections that sent something since the last reading count, so an idle connection's old time never counts.
The systems give averages, though, so answers can count as late for some seconds after the link is free.
The middle place decides, by far places when any answered: one slow server says nothing of the link.
A place first heard while answers come late has no quiet time yet and is left out.
What was heard stands for ten seconds.
These times and addresses stay in memory, and none crosses the connection.

The task is then `network.filledBy`, which the task's Use line, the first mate's computers read and a panel's `computers.resources` name.
Its crewmate hears it once per download (`LinkNotice`,
`src/core/placed/linkNotice.ts`),
by the wake `download-fills-link`,
with the ways on:
start it again with `--download`,
or pause it and check back once nobody is likely there.
A download is the command it runs in, so what a script fetches one after another is one download.
It is remembered across restarts by `download-fills-link:<computer or home>:<download>`, where the download is a name made of its process number and birth.
The app stops, pauses and slows nothing.

## What it does not see

- A computer where nothing else gets an answer while the download runs: how late answers are is unknown, so nobody is named.
- On Linux, a download by UDP, such as HTTP/3, or by a program of another account, such as Docker's service.
- On a Mac, what a virtual machine fetches by itself: its traffic is no program's.
- On Windows, every download outside a relay.
- On Linux, a connection that opens and closes between two readings, and what one carried after its last listing.
  So a program that fetches over many short connections, as a package install can, reads low and may go unnamed.
- Programs that each live under two seconds, which may come and go between two readings.

## Checks

- `src/core/placed/linkStretch.bounded.test.ts` checks when a crewmate is told, over every order of five stretches of readings, a restart among them.
- `src/core/placed/networkWatch.test.ts` holds the figures, every set of parts a system may leave out, a relay's word and how late answers are.
- `src/core/placed/linuxNetwork.test.ts` reads what Linux prints.
- `src/core/placed/networkReader.integration.test.ts` sends 2 MB and compares each system's own counts with what the system prints, on macOS, Linux and Windows.

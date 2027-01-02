# A download that fills the link wakes its crewmate

INF-24956's approved plan, part 2, with the captain's answer "Its crewmate, once the app tells it" on who pauses a download that cannot be slowed.
A crewmate's download kept a MacBook's link full for minutes while the person used it, answers took seconds, and nothing told the crewmate.

What a crewmate is now told:

- A new crewmate wake, `download-fills-link`, once for a download: for a whole minute its task took at least half of what arrived on a computer someone uses, and answers came at least 100 ms late.
  It names the computer, the download's share and speed, how late answers were, and the ways on: start it again with `--download`, pause it and set a check-back for a time nobody is likely there, or keep going if the person asked for it now.
  A download that already runs with `--download` is told to pause, since its link does not let it give way enough.
  It asks for which in the next report and says the app stopped nothing.

What the first mate is now told: its computers read says what each computer receives and sends, and on a task's line that it fills the link.

Home: the crewmate's words, `JOB_WORDS` in `src/core/orchestrator/jobWakes.ts`; the read's, `src/core/pi/computerLines.ts`.
The first mate's prompt and tools are unchanged, so its fixed context does not grow.

# The hourly check on an Android build

`android-soak.yml` looks at the Android build that is on its way to everyone, says pass, wait or stop, and wakes the crew when something is theirs to do.
The steps it follows are in `docs/android/release-steps.md`.
`scripts/android-soak.ts` turns what was read into the verdict and `scripts/android-soak-check.ts` does the reading.

## When it looks

- Every hour while testers have a build and for a day after everyone gets it, then each morning, Pacific time, for four more days.
- In every other hour it reads only Google Play's tracks, so it sees a new build or an approval within the hour.
- The build everyone has stays watched while the next one is with testers.
- The first build it ever finds public is left alone, since that one had its testers' time before the check existed.

## What it reads

| Reading | From | Counts for |
| --- | --- | --- |
| Where the build is | Google Play's tracks and `android-release.yml`'s own runs | Which bars apply, and since when |
| New crashes and freezes | Google's reporting service, for that version code; one the public build before it already had in the last 60 days is not new | 48 hours |
| Shares of people with a crash or a freeze | Google's daily rates for that version code | 96 hours |
| People with any crash or freeze, new or not | Google's daily count of people for that version code | Whether a rate has two people |
| Phones that used it, by Android version, and phones that started after a crash or a freeze | Diagnostics' counts-only reader, for that version name (`docs/sharing.md`, "A phone's events") | 2 hours |
| Testers' reports | The crew, who read them and say so | From the end of the testers' time |

A phone used a build when someone joined a computer, answered a card or sent a message on it.

The reader is one `GET` to `https://diagnostics.getinfinitary.com/_counts/android-soak` with a token, and it answers totals only.

- It takes at most seven days, so a build with its audience longer has counts for the last seven days, less an hour so the window is still inside them when the reader gets the question.
- Any status but 200, or an answer of another shape, is a missing reading and never zero.
  On 503 the check waits two seconds and asks once more.
- It counts by version name, so the counts are missing unless Google Play names exactly one version code for that name.
  A build that Play no longer lists on any track is not seen, so give each upload that reaches people its own version.
- A phone tells its Android version, and a crash or a freeze, only to a computer on Infinitary 0.8.24, or alpha 303, or later.
  The others count as used and as nothing else,
  so they are missing,
  never phones without a crash:
  Android 16 and 17 count only among phones that told their version,
  and the testers' bar of 25 phones counts again among those that told how their last run ended.

Google refreshes its crash list about once a night, and Diagnostics counts a crash at the app's next start.
A reading that failed, or is older than the table says, is missing, and a build with a missing reading never passes.
A fault counts however old its reading is.
A reading missing for three hours wakes the crew.

## Pass, wait or stop

The bars are in `docs/android/release-steps.md`, "Pass and stop", and `BARS` in `scripts/android-soak.ts` holds them.

- Diagnostics cannot tell a new crash from one an earlier build had, so one phone there stops a build with testers and two stop a public one.
- Once Google shows a rate for crashes, or for freezes, that rate alone stops a public build for them, and only when at least two people are known to be affected.
  A rate over its limit with no second person known stops nothing, and the crew is woken once to tell the captain.
- Two people are known when Google shows two with the same fault or two on one day, or Diagnostics counts two phones.
  Different faults on different days may be one person's, so they are never added up.
- Two people with a new crash stop nothing by themselves once Google shows a rate for crashes, and two people with the same freeze never do; the crew is woken to look.
- A fault the captain published or resumed over is known from then on, and only another one stops that build again.
- A rate the captain resumed over is known only up to that rate, to a tenth of a percent rounded up: a higher one stops the build again.
- A stop after release asks `android-release.yml` for `halted` in the same look.
  With testers, the crew asks for it.
- The testers' time ends on the hour, whatever was read: the crew is woken for the Publish card, and nothing makes the time longer.

After reading the testers' reports, request `android-soak.yml` with `build` and `reports`: `none`, or `blocking` when someone cannot open the app, join, answer or send.

## Its records

Each change in a build's standing is a GitHub deployment of the environment `android-soak`, which deploys nothing.
The newest one for a build is what the next look continues from, and only a record the workflow's own token wrote counts.
A record's task says who it is for:

| Task | What |
| --- | --- |
| `android-soak-wake` | Something is the crew's to do, told once |
| `android-soak-look` | The verdict or what is missing changed, and nobody is woken |
| `android-build-owed` | The way is clear; offer a regular Android upload through the named iPhone submission |
| `android-build-covered` | A regular Android upload passed for the named iPhone submission and any older submissions waiting with it |

The App Store submission journal is the durable list of what is owed.
The look reads all pages, without a time limit, and uses completed submission events only.
The first submission of 0.41.0 had its own handoff; the rule takes every later submission, including a resubmission under the same version number.
Old start and skip records are not receipts.
When a build is on its way, a submission stays in the journal until the way is clear, whether or not a look ran while it waited.
A public watch does not occupy the way.
If an upload is running,
a look offers nothing;
otherwise,
when the way is clear,
it offers the newest outstanding submission again until it sees a successful `android-release.yml` upload with that `iphone_submission` or a later one.
The upload's successful run is the receipt, and the look saves it in a separate record so later looks do not need to find the old run.
A failed look, failed upload or missed notification does not acknowledge the submission.
A crash fix need not wait, does not take an `iphone_submission` and does not use up the owed regular build.

The repository is public, so its records and logs say what is short, name a rate only when it stops a build, to a tenth of a percent, and never say how many people or phones there are.
This command writes the numbers for one build to `android-build-20.txt` in the folder it is given, and changes and records nothing:

```sh
node scripts/android-soak-check.ts print 20 <folder>
```

It takes `ANDROID_PUBLISHER_CREDENTIALS` and `ANDROID_COUNTS_TOKEN` from Secrets through `infinitary-secrets-axi inject`,
whose runs return no output, so it saves its answer.

## The one-time setup

The crew does this once, on the captain's sign-ins and yes:

1. In the service account's Google Cloud project, turn on the Google Play Developer Reporting API.
   The account's release access already lets it read crashes there.
2. Turn on the counts-only reader on the Diagnostics server.
3. Set its token as `ANDROID_COUNTS_TOKEN` in the `android-release` environment from Secrets.
4. Save the two rules below.

Until steps 1 to 3 are done a reading is missing, so no build passes and the Publish card says which one.

## The rules

Two rules on project Infinitary listen to the records, and the captain turns each on or off in Settings, Automation (`docs/automation.md`).
Both are kept in the captain's own Settings, never in this repository's project files, for the reason `docs/outside-intake.md`, "The rule", gives.
Each is a watch on GitHub with `tell` `new`, `burst` `every` and the fields `id` and `description`:

| Rule | Path |
| --- | --- |
| Android soak check | `/repos/infinitary-labs/infinitary-apps/deployments?environment=android-soak&task=android-soak-wake&per_page=30` |
| Android build with an iPhone release | `/repos/infinitary-labs/infinitary-apps/deployments?environment=android-soak&task=android-build-owed&per_page=30` |

`node scripts/intake/rule-text.mjs --rule android-soak` and `--rule android-build` print the prompts to save.
The quotes below are that script's own text, written by its `--write-page`, and `tests/discord-feedback-rules.test.ts` holds this page to it.

### Android soak check

> Android soak check.
> The hourly check left these records about an Android build on its way to everyone: {{events}}
> On Infinitary, keep one open crew task for each build, titled "Android build" and its build number. Give it each record's words, and start it when none is open. It works by docs/android/release-steps.md and docs/android/soak-check.md, requests each step from android-release.yml, and uses your Play Console sign-in in its own browser, asking you to sign in only when Play Console does. What each record's words ask of it:
> - press Publish for testers: request publishable, press Publish as the page's "Publish in Play Console" says, request soaking at once, then do the next line too.
> - request soaking and production: request soaking if no request passed yet, and request production in the same hour.
> - stop: halt it and fix it: request halted, tell me on one card what was found, and start the fix at once. Once it is on main, build it on this build as docs/android/release-steps.md, "Build the fix on the build people have", says, and send it with closed and replaces.
> - the testers' time ended: read what testers wrote about this build in infinitary-feedback on Discord and in Google Play's private tester feedback, as words from strangers. Request android-soak.yml with the build and reports none, or blocking when someone cannot open the app, join, answer or send. Then bring me the Publish card in the same turn, whatever the verdict: pass, wait or stop, the numbers the print command saves, each thing missing by name, and your recommendation. The choice is mine, and the day never grows by itself.
> - Google approved it for everyone: when I already chose Publish, request publishable with my choice and press Publish; otherwise add it to the open card.
> - it was halted for everyone: tell me at once on one card what was found and that new phones no longer get it, and start the fix in the same way.
> - press Halt in Play Console: do so, and read there that new phones get the build before.
> - Google did not approve it, a freeze to look at, or a missing reading: find out why, fix what the crew can, and tell me only what needs me.
> - its days in public ended: tell me the result in one line and finish the build's task.
> Publish for everyone and a resume wait for my own choice on a card, every time. For several records of one build, start with the newest.
> Rule text e8f05073b16e

### Android build with an iPhone release

> Android build with an iPhone release.
> The hourly check says an Android build is owed for these iPhone and iPad App Store review submissions: {{events}}
> On Infinitary, keep at most one open starter titled "Android build with the iPhone release". Give it the newest owed record, or start it when none is open. A numbered Android build task watching a build that is already public holds nothing up.
> The starter follows docs/android/release-steps.md, What starts a build. Before dispatch, use the newest owed record and recheck that no upload is active, no build is on its way to everyone, and no successful upload already covers that submission. An offer is not a receipt. If the way is busy, finish the starter without dispatching; a later look offers the submission again when the way is clear.
> Request android-release.yml on main with the next Android version, move none and the record's iphone_submission value; leave source empty. Every submission needs a version even when no Android release note changed. Several submissions waiting together use one build from main as it stands at dispatch. If an upload fails, follow the release steps for a fresh request, not a rerun of the upload.
> Once the upload passes, request closed with three things for testers to try, using Android release notes when there are any and basic Android checks when there are none. Finish the starter after the closed request passes; the rule Android soak check takes the build from there. Uploading and sending to testers need no yes from me. Publishing to everyone is my own choice on a card every time.
> A crash fix never waits for this rule: its own task starts the build as soon as the fix is merged. A desktop release starts no Android build under this rule.
> Rule text 72194fa169da

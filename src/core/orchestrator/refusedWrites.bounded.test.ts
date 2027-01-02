import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type FakeCrewmate,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  readPrompt,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { refuseWrites } from "../../../tests/helpers/refusedWrites";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";
import type { PiModelRef } from "../routing/routingEngine";
import { UsageStore } from "../storage/usageStore";
import { Ticker } from "./ticker";

/**
 * Outside issue #2718: with a full disk, a task went on saying it ran or was
 * starting with no crewmate behind it, and neither a stop nor a message ended
 * that. Whichever writes of a start or of a turn's end the disk refuses - from
 * each one on, for every number in a row until there is space - the task ends
 * at rest, in line, working or closed, and a finished turn keeps its report.
 */
const MINUTE = 60_000;
const CLAUDE: PiModelRef = { provider: "anthropic-claude", id: "claude-fable-5" };
const REPORT = "The fix is in and the checks pass.";
const NEXT = "The background build passed too.";
/** What the reported turn's last model response used, as a session says it. */
const SPENT = { input: 90_000, output: 3_000, cost: 0.6 };
const DIED = "Claude Code process exited with code 1";
/** What Pi's session throws when a full disk refuses a line of its transcript. */
const noSpace = () =>
  Object.assign(new Error("ENOSPC: no space left on device, write"), {
    code: "ENOSPC",
    errno: -28,
    syscall: "write",
  });

fakeCrewTimersEachTest();

const open = new Set<() => void>();
afterEach(() => {
  for (const close of open) close();
  open.clear();
  vi.restoreAllMocks();
});

function world() {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const sessions: FakeCrewmate[] = [];
  let id = "";
  const opening: { press?: () => void; pressed?: true } = {};
  const crew = setup(fakeCrewmate(), {
    routedModel: CLAUDE,
    recordUsage: (input) => new UsageStore(crew.db).record({ ...input, at: Date.now() }),
    open: async (spec) => {
      const crewmate = fakeCrewmate({
        sessionId: `s${sessions.length + 1}`,
        resume: (spec.shape.turns === "rolling" ? spec.shape.record.resume : undefined) ?? {
          backend: "pi",
          sessionFile: `/tmp/refused-s${sessions.length + 1}.jsonl`,
        },
        model: spec.model ?? CLAUDE,
      });
      // A turn its client began streams until that turn ends.
      const { emit, isStreaming } = crewmate;
      let goingOn = false;
      crewmate.isStreaming = () => goingOn || isStreaming();
      crewmate.emit = (event) => {
        if (event.type === "continuation_started") goingOn = true;
        if (event.type === "continuation_ended") goingOn = false;
        emit(event);
      };
      // A real session's abort ends the turn it runs, and does nothing when it runs none.
      crewmate.abort = async (failure?: string) => {
        crewmate.aborts.push(failure);
        if (!crewmate.isStreaming()) return;
        crewmate.emit({ type: "turn_end", taskId: id });
        if (goingOn) crewmate.emit({ type: "continuation_ended" });
        else crewmate.settle();
      };
      sessions.push(crewmate);
      if (opening.press) {
        opening.pressed = true;
        opening.press();
      }
      return crewmate;
    },
  });
  const disk = refuseWrites(crew.db);
  const ticker = new Ticker({ timers: { repeat: () => 0, cancel: () => {} } });
  crew.supervisor.watch.startWatchdog(ticker, () => () => {});
  const close = () => {
    disk.restore();
    crew.supervisor.watch.stopWatchdog();
  };
  open.add(close);
  const settle = async (times = 4) => {
    for (let n = 0; n < times; n += 1) await tick();
  };
  return {
    ...crew,
    disk,
    settle,
    /**
     * One case of many is over. The console's spies keep each error they were given and a timer
     * keeps what it would run, so both go too, or the case's crew and database would stay
     * (docs/test-cohorts/long-tests-close-databases.md).
     */
    async done() {
      close();
      open.delete(close);
      await crew.supervisor.disposeAll();
      vi.clearAllTimers();
      vi.restoreAllMocks();
      crew.db.close();
      await freeSpentMemory();
    },
    opening,
    live: () => {
      const last = sessions.at(-1);
      if (!last) throw new Error("no session opened");
      return last;
    },
    aborts: () => sessions.flatMap((session) => session.aborts).length,
    record: () => {
      const record = crew.tasks.get(id);
      if (!record) throw new Error("the task is gone");
      return record;
    },
    prompts: () => sessions.flatMap((session) => session.promptCalls),
    heard: () => [
      ...sessions.flatMap((session) => session.promptCalls),
      ...sessions.flatMap((session) => session.steers.map((steer) => steer.text)),
    ],
    get id() {
      return id;
    },
    set id(value: string) {
      id = value;
    },
    /** The app's own once-a-minute passes. */
    async minutes(count: number) {
      for (let n = 0; n < count; n += 1) {
        vi.setSystemTime(Date.now() + MINUTE);
        ticker.tick();
        await settle(2);
      }
    },
  };
}
type World = ReturnType<typeof world>;

/** What is wrong with where the task stands, or undefined: its record and its crewmate must agree. */
function stuck(w: World): string | undefined {
  const record = w.tasks.get(w.id);
  // Left taken, a close's stay holds every later drop, cancel and message.
  if (w.tasks.stays.door(w.id, "close").kind === "wait") return "held by a close that is over";
  if (record?.status === "open" && w.tasks.starts.startAttemptOf(w.id)) return "shows Starting";
  if (record?.status !== "active") return undefined;
  const runtime = w.supervisor["tasks"].get(w.id);
  const says = record.activity === "running" || record.activity === "starting";
  if (!runtime) return says ? `says ${record.activity} with no crewmate` : undefined;
  const works = runtime.session?.isStreaming() === true;
  if (runtime.turn.busy && !works) return "a turn with nothing running it";
  if (says !== works) return `says ${record.activity} with a session ${works ? "at work" : "idle"}`;
  return undefined;
}

/** What the crew's own list says of its stall, as the first mate reads it. */
const stalled = (w: World) => w.supervisor.facts.crewStatus(w.id)[0]?.stalled;

const queued = async (w: World) => {
  const made = await w.supervisor.intake.commission({
    title: "Fix the test",
    intent: intentOf("fix it"),
    startAfter: { at: Date.now() + 60 * MINUTE },
  });
  w.id = made.taskId;
  await w.settle(1);
};

/** The three ways a start begins, each from its claim to its first prompt. */
const START = {
  "a new task": {
    go: async (w) => {
      const made = await w.supervisor.intake.commission({
        title: "Fix the test",
        intent: intentOf("fix it"),
      });
      w.id = made.taskId;
    },
  },
  "a queued task whose wait ended": {
    before: async (w) => {
      await queued(w);
      vi.setSystemTime(Date.now() + 60 * MINUTE + 1);
    },
    go: (w) => w.supervisor.watch.sweepGates(Date.now()),
  },
  "a pressed Start": {
    before: queued,
    go: (w) => w.supervisor.hostOps.runTaskOp(w.id, "start-task"),
  },
} satisfies Record<string, { before?: (w: World) => Promise<void>; go: (w: World) => unknown }>;

const started = async (w: World) => {
  await START["a new task"].go(w);
  await w.settle();
};

/** A turn its client began by itself is running. */
const goesOn = async (w: World) => {
  w.live().emit({ type: "turn_end", taskId: w.id });
  w.live().finishPrompt();
  await w.settle();
  w.live().emit({ type: "continuation_started" });
  await w.settle(1);
};

const reported = (w: World) => {
  w.live().emit({ type: "assistant_delta", taskId: w.id, text: REPORT });
  w.live().emit({ type: "turn_end", taskId: w.id, usage: SPENT });
  w.live().finishPrompt();
};

/** The client goes on by itself once its reported turn is over, saved or not. */
const reportedAndGoesOn = async (w: World) => {
  reported(w);
  await w.settle(1);
  w.live().emit({ type: "continuation_started" });
  w.live().emit({ type: "assistant_delta", taskId: w.id, text: NEXT });
};

const FAILED = "API Error: 529 overloaded";
const providerFails = (w: World) => {
  w.live().emit({ type: "turn_failed", taskId: w.id, error: FAILED });
  w.live().emit({ type: "turn_end", taskId: w.id });
};

/**
 * How a turn ends; `reports` is the finished work it leaves, `fails` a provider's failure the lane
 * retries, `cut` a turn the full disk ended before its answer, whose words go again.
 */
const END: Record<
  string,
  {
    before?: (w: World) => Promise<void>;
    go: (w: World) => unknown;
    reports?: readonly string[];
    fails?: true;
    cut?: true;
    dies?: true;
  }
> = {
  "a report": { reports: [REPORT], go: reported },
  "a report of a turn its client began": {
    reports: [REPORT],
    before: goesOn,
    go: (w) => {
      w.live().emit({ type: "assistant_delta", taskId: w.id, text: REPORT });
      w.live().emit({ type: "turn_end", taskId: w.id, usage: SPENT });
      w.live().emit({ type: "continuation_ended" });
    },
  },
  "a report its client still goes on after": { reports: [REPORT], go: reportedAndGoesOn },
  "a report and another of the turn its client began next": {
    reports: [REPORT, NEXT],
    go: async (w) => {
      await reportedAndGoesOn(w);
      w.live().emit({ type: "turn_end", taskId: w.id });
      w.live().emit({ type: "continuation_ended" });
    },
  },
  "a report and a provider's failure of the turn its client began next": {
    reports: [REPORT],
    fails: true,
    go: async (w) => {
      await reportedAndGoesOn(w);
      providerFails(w);
      w.live().emit({ type: "continuation_ended", error: FAILED });
    },
  },
  "a provider's failure": {
    fails: true,
    go: (w) => {
      providerFails(w);
      w.live().finishPrompt();
    },
  },
  "a provider's failure of a turn its client began": {
    fails: true,
    before: goesOn,
    go: (w) => {
      providerFails(w);
      w.live().emit({ type: "continuation_ended", error: FAILED });
    },
  },
  "a line of its transcript the disk refuses": {
    cut: true,
    before: async (w) => {
      readPrompt(w.live());
      expect(w.supervisor["tasks"].get(w.id)?.heardRows?.size).toBe(1);
    },
    go: (w) => w.live().failPrompt(noSpace()),
  },
  "a prompt its transcript has no space for": {
    cut: true,
    go: (w) => w.live().failPrompt(noSpace()),
  },
  "its client's death": { dies: true, go: (w) => w.live().failPrompt(DIED) },
};

/**
 * The record keeps each report of the end and what its turn used, and the first
 * mate reads it once. A report saved late is sorted as things stand then: when a
 * message or a retry `goesOn` in line, its crewmate moves next and nobody is woken.
 */
const keepsReports = (w: World, reports: readonly string[] = [], goesOn = false) => {
  if (reports.includes(REPORT))
    expect(
      w.db.prepare("SELECT input, output, cost FROM usage_events WHERE task_id = ?").all(w.id),
    ).toEqual([SPENT]);
  const line = w.tasks
    .timeline(w.id)
    .map((event) => event.text)
    .join("\n");
  for (const report of reports) {
    expect(line).toContain(report);
    const told = w.ops.filter((op) => op.includes(report)).length;
    const sorted = w.db
      .prepare("SELECT rule FROM decisions WHERE kind = 'sort' AND instr(wake, ?) > 0")
      .all(report);
    if (goesOn && told === 0) expect(sorted).toEqual([{ rule: "still-moving" }]);
    else expect(told).toBe(1);
  }
};

const attempt = async (go: () => unknown) => {
  try {
    await go();
  } catch {
    // Its caller is told; what the task is left as is what these cases read.
  }
};

/** What the one who asked was refused with, or undefined when it was taken. */
const said = async (go: () => unknown): Promise<unknown> => {
  try {
    await go();
    return undefined;
  } catch (caught) {
    return caught;
  }
};

const PARTS = 4;

/**
 * Runs `check` for each commit `act` makes, refused with every number of those
 * after it: none, one more, and so on, until the disk refuses all that come
 * before `check` gives it space. The lengths between matter: a stop can have
 * its first write refused and its next one taken. `part` runs every
 * `PARTS`th first write, for a case too long for one test's time limit.
 */
async function eachRefusal(
  before: (w: World) => Promise<void>,
  act: (w: World) => unknown,
  check: (w: World, at: string) => Promise<void>,
  part?: number,
) {
  const counted = world();
  await before(counted);
  counted.disk.arm();
  await attempt(() => act(counted));
  await counted.settle();
  const commits = counted.disk.seen.commits;
  await counted.done();
  expect(commits).toBeGreaterThan(part ?? 0);
  const wrong: string[] = [];
  for (let n = 1 + (part ?? 0); n <= commits; n += part === undefined ? 1 : PARTS)
    for (let row = 1, all = false; !all; row += 1) {
      const w = world();
      const at = `${row} in a row from write ${n} of ${commits}`;
      await before(w);
      w.disk.arm(n, n + row - 1);
      await attempt(() => act(w));
      await w.settle();
      expect(w.disk.seen.refused, at).toBeGreaterThan(0);
      try {
        await check(w, at);
      } catch (caught) {
        wrong.push(`${at}: ${caught instanceof Error ? caught.message.split("\n")[0] : caught}`);
      }
      all = w.disk.seen.refused < row;
      await w.done();
    }
  expect(wrong).toEqual([]);
}

/** The disk has space again and the regular passes run. */
const recovers = async (w: World) => {
  w.disk.clear();
  await w.minutes(3);
};

const WAYS: Record<string, { go: (w: World) => unknown; holds: (w: World) => void }> = {
  "a stop": {
    go: (w) => w.supervisor.sessions.interruptCrewmate(w.id, "interrupt"),
    holds: (w) => {
      // A turn it reached ends as stopped, so its words so far are no report to act on.
      const told = w.ops.find((op) => op.includes(NEXT));
      if (told && w.aborts() > 0) throw new Error(`the stopped turn was told as finished: ${told}`);
    },
  },
  "a cancel": {
    go: (w) => w.supervisor.sessions.interruptCrewmate(w.id, "cancel"),
    holds: (w) => {
      if (!w.tasks.isClosed(w.record())) throw new Error("the cancel did not close it");
    },
  },
  "a message": {
    go: (w) => w.supervisor.steer.steerCrewmate(w.id, "are you there?", "captain"),
    holds: (w) => {
      const record = w.record();
      const waits = w.inbox.allFor(w.id).length > 0;
      if (!w.heard().some((text) => text.includes("are you there?")) && !waits)
        throw new Error(`the message was lost (${record.status})`);
    },
  },
};

/** What a press in the window does; one the app does not take answers why. */
const pressed = async (press: () => unknown) => {
  const refused = await press();
  if (refused !== undefined) throw new Error(String(refused));
};
const drops = (w: World) => pressed(() => w.supervisor.hostOps.runTaskOp(w.id, "stop-task"));

const TAB_STOP = "the Crewmate tab's Stop";

/** The ways above, and the window's own Stop and Drop. */
const LEFT_WAYS: typeof WAYS = {
  ...WAYS,
  [TAB_STOP]: {
    go: (w) =>
      pressed(async () => {
        const answer = await w.supervisor.steer.interruptFromCrewmateTab(w.id);
        return answer.ok ? undefined : answer.text;
      }),
    holds: () => {},
  },
  "the record's Drop": {
    go: drops,
    holds: (w) => {
      if (!w.tasks.isClosed(w.record())) throw new Error("the drop did not close it");
    },
  },
};

const FRESH = "a fresh attempt that replaces it";

/** How a person or the first mate ends a task whose crewmate is there. */
const CLOSES: Record<string, (w: World) => Promise<unknown>> = {
  "close as done": (w) =>
    w.supervisor.settling.closing.closeTask(w.id, {
      status: "done",
      reason: "finished",
      actor: "captain",
    }),
  "a drop": (w) =>
    w.supervisor.settling.closing.closeTask(w.id, {
      status: "dropped",
      reason: "discarded",
      actor: "captain",
    }),
  "the record's Drop": drops,
  [FRESH]: (w) =>
    w.supervisor.intake.commission({
      title: "Fix the test again",
      intent: intentOf("fix it"),
      shape: { escalate_from: w.record().key || w.id },
    }),
};

/** Everything a person or the first mate presses, with what each must leave. */
const PRESSES: typeof WAYS = {
  ...LEFT_WAYS,
  ...Object.fromEntries(
    Object.entries(CLOSES).map(([name, go]) => [
      name,
      {
        go,
        holds: (w: World) => {
          if (!w.tasks.isClosed(w.record())) throw new Error(`${name} did not close it`);
        },
      },
    ]),
  ),
};

/** Where a press can find the task. */
const FOUND: Record<string, (w: World) => Promise<unknown>> = {
  "at work": async () => {},
  "with a report that waits to be saved": async (w) => {
    w.disk.arm(1, Number.POSITIVE_INFINITY);
    reported(w);
    await w.settle();
    w.disk.clear();
  },
  "left running with no crewmate": async (w) => w.supervisor.sessions.stopRuntime(w.id),
};

const INTERRUPTED = "could not save its record";
const toldInterrupted = (w: World) => w.ops.filter((op) => op.includes(INTERRUPTED)).length;

describe("a write of a crewmate's record the disk refuses", () => {
  for (const [name, start] of Object.entries(START))
    it(`never leaves ${name} starting with no crewmate`, async () => {
      await eachRefusal(
        async (w) => ("before" in start ? start.before(w) : undefined),
        start.go,
        async (w) => {
          // Its caller was refused after the record was made: the task is there all the same.
          w.id ||= w.tasks.listLive()[0]?.id ?? "";
          if (!w.id) return;
          const cut = w.record().status === "active" && w.prompts().length === 0;
          await recovers(w);
          expect(stuck(w)).toBeUndefined();
          // The disk refused the app's own record: that is never the work's failure.
          expect(w.record().closedReason ?? null).toBeNull();
          // A start or first turn the refusal ended is told once, whichever of the two it was.
          expect(w.ops).toHaveLength(cut ? 1 : Math.min(w.ops.length, 1));
        },
      );
    });

  for (const [name, end] of Object.entries(END))
    it(`never leaves a task running after ${name}`, async () => {
      await eachRefusal(
        async (w) => {
          await started(w);
          await end.before?.(w);
        },
        end.go,
        async (w) => {
          const asked = w.prompts().length;
          await recovers(w);
          expect(stuck(w)).toBeUndefined();
          const record = w.record();
          keepsReports(w, end.reports, end.fails);
          // Finished work is neither done again nor closed as failed.
          if (end.reports) expect(record.closedReason ?? null).toBeNull();
          if (end.reports && !end.fails) expect(w.prompts().length - asked).toBe(0);
          // The lane carries on what the provider failed.
          if (end.fails) {
            const carried = w.inbox.allFor(w.id).length + w.prompts().length - asked;
            expect(carried).toBeGreaterThan(0);
            expect(w.tasks.turns.lastFailure(w.id)?.error).toContain("529");
          }
          if (end.cut) {
            expect(record.closedReason ?? null).toBeNull();
            expect(w.inbox.allFor(w.id).length + w.prompts().length - asked).toBe(1);
            expect(toldInterrupted(w)).toBe(1);
          }
          if (end.dies) {
            expect(record.closedReason).toBe("failed");
            expect(w.ops.some((op) => op.includes(DIED))).toBe(true);
          }
        },
      );
    });

  for (const [way, { go, holds }] of Object.entries(WAYS)) {
    it(`answers ${way} to a start the disk refuses, during the refusal or once it is over`, async () => {
      for (const during of [true, false])
        await eachRefusal(queued, START["a pressed Start"].go, async (w) => {
          if (!during) w.disk.clear();
          const told = await said(() => go(w));
          await w.settle();
          await recovers(w);
          expect(stuck(w)).toBeUndefined();
          if (told === undefined) holds(w);
        });
    });

    for (const [name, end] of Object.entries(END).filter(([, one]) => !one.dies))
      it(`answers ${way} after ${name}, during the refusal or once it is over`, async () => {
        for (const during of [true, false])
          await eachRefusal(
            async (w) => {
              await started(w);
              await end.before?.(w);
            },
            end.go,
            async (w) => {
              if (!during) w.disk.clear();
              const asked = w.prompts().length;
              const waited = w.supervisor["unsaved"].waits(w.id, "end");
              const refused = await said(() => go(w));
              await w.settle();
              await recovers(w);
              expect(stuck(w)).toBeUndefined();
              // Stopped while it still read as running, a task does not start again by itself: only
              // words its conversation never read go to it.
              if (end.cut && way === "a stop" && waited)
                expect(w.prompts()).toHaveLength(asked + (end.before ? 0 : 1));
              // Whoever sent it was told, or it took.
              if (refused === undefined) holds(w);
              else if (way !== "a message" || !during) throw refused;
              if (end.reports)
                expect(
                  w.tasks
                    .timeline(w.id)
                    .map((event) => event.text)
                    .join("\n"),
                ).toContain(REPORT);
            },
          );
      });
  }

  for (const [way, { go, holds }] of Object.entries(LEFT_WAYS))
    it(`answers ${way} to a task left running with no crewmate`, async () => {
      for (const full of [false, true]) {
        const w = world();
        await started(w);
        await w.supervisor.sessions.stopRuntime(w.id);
        expect(stuck(w)).toBe("says running with no crewmate");
        if (full) w.disk.arm(1, Number.POSITIVE_INFINITY);
        const refused = await said(() => go(w));
        // A message the disk will not take is refused to whoever sent it.
        if (!full || way !== "a message") expect(refused).toBeUndefined();
        await w.settle();
        if (full) await recovers(w);
        // A message waits for the pass, which looks twice: a start can stand between two of its steps.
        else if (way === "a message") await w.minutes(2);
        expect(stuck(w)).toBeUndefined();
        if (refused === undefined) holds(w);
      }
    });

  for (const [way, { go, holds }] of Object.entries(PRESSES))
    for (const [found, find] of Object.entries(FOUND)) {
      const press = async (part?: number) => {
        await eachRefusal(
          async (w) => {
            await started(w);
            await find(w);
          },
          go,
          async (w) => {
            await recovers(w);
            expect(stuck(w)).toBeUndefined();
            if (found.includes("report")) keepsReports(w, [REPORT], way === "a message");
            // With space again, whatever the refusal left takes the same press; a tab
            // offers Stop only while a turn runs.
            const offered = way !== TAB_STOP || w.record().activity === "running";
            if (!w.tasks.isClosed(w.record()) && offered) {
              expect(await said(() => go(w))).toBeUndefined();
              await w.settle();
              await w.minutes(2);
            }
            expect(stuck(w)).toBeUndefined();
            holds(w);
            if (way !== "a message")
              expect(w.aborts() > 0 || w.record().activity !== "running").toBe(true);
          },
          part,
        );
      };
      const name = `ends ${way} on a task ${found}, whichever of its own writes the disk refuses`;
      // A fresh attempt's writes hold a whole start too.
      if (way !== FRESH) it(name, () => press());
      else
        for (let part = 0; part < PARTS; part += 1)
          it(`${name} (part ${part + 1} of ${PARTS})`, () => press(part));
    }

  for (const found of ["at work", "left running with no crewmate"])
    it(`drops a task ${found} on a disk that stays full for some passes, and never tells it as interrupted`, async () => {
      for (const passes of [0, 1, 2, 3, 4])
        await eachRefusal(
          async (w) => {
            await started(w);
            await FOUND[found]?.(w);
          },
          drops,
          async (w) => {
            await w.minutes(passes);
            await recovers(w);
            expect(stuck(w)).toBeUndefined();
            expect(w.tasks.isClosed(w.record())).toBe(true);
            expect(toldInterrupted(w)).toBe(0);
          },
        );
    });

  it("tells the first mate once of a task it ended after a disk that stayed full for some passes", async () => {
    for (const passes of [0, 1, 2, 3, 4]) {
      const w = world();
      await started(w);
      await w.supervisor.sessions.stopRuntime(w.id);
      w.disk.arm(1, Number.POSITIVE_INFINITY);
      await w.minutes(passes);
      await recovers(w);
      expect(stuck(w)).toBeUndefined();
      expect(toldInterrupted(w), `${passes} passes on a full disk`).toBe(1);
      await w.done();
    }
  });

  for (const [name, end] of Object.entries(END))
    it(`holds and tries no more the longer the disk refuses ${name}`, async () => {
      const w = world();
      await started(w);
      await end.before?.(w);
      w.disk.arm(1, Number.POSITIVE_INFINITY);
      await end.go(w);
      await w.settle();
      const held = () =>
        [...w.supervisor["unsaved"]["waiting"].values()].reduce((sum, one) => sum + one.length, 0);
      const triedIn = async (minutes: number) => {
        const before = w.disk.seen.refused;
        await w.minutes(minutes);
        return w.disk.seen.refused - before;
      };
      await w.minutes(10);
      const early = { held: held(), tried: await triedIn(10) };
      expect(early.held).toBeGreaterThan(0);
      await w.minutes(100);
      expect(held()).toBeLessThanOrEqual(early.held);
      expect(await triedIn(10)).toBeLessThanOrEqual(early.tried);
      await recovers(w);
      expect(stuck(w)).toBeUndefined();
      keepsReports(w, end.reports);
    });

  for (const [name, close] of Object.entries(CLOSES))
    it(`never lets ${name} lose a report that waits to be saved`, async () => {
      for (const during of [true, false])
        await eachRefusal(started, reported, async (w) => {
          if (!during) w.disk.clear();
          const refused = await said(() => close(w));
          await w.settle();
          await recovers(w);
          expect(stuck(w)).toBeUndefined();
          expect(
            w.tasks
              .timeline(w.id)
              .map((event) => event.text)
              .join("\n"),
          ).toContain(REPORT);
          if (refused === undefined) expect(w.tasks.isClosed(w.record())).toBe(true);
          else if (!during) throw refused;
        });
    });

  it("sets a message aside after three tries when only the transcript finds no space", async () => {
    const w = world();
    await started(w);
    for (let n = 0; n < 60; n += 1) {
      if (w.live().isStreaming()) w.live().failPrompt(noSpace());
      await w.minutes(1);
    }
    expect(stuck(w)).toBeUndefined();
    expect(w.record().closedReason ?? null).toBeNull();
    expect(w.prompts()).toHaveLength(3);
    expect(toldInterrupted(w)).toBe(3);
  });

  it("closes a task cancelled while its start still opened, whatever the disk refuses then", async () => {
    await eachRefusal(
      async (w) => {
        await queued(w);
        w.opening.press = () => void attempt(() => WAYS["a cancel"]?.go(w));
      },
      START["a pressed Start"].go,
      async (w) => {
        await recovers(w);
        expect(stuck(w)).toBeUndefined();
        if (w.opening.pressed) expect(w.record().closedReason).toBe("cancelled");
      },
    );
  });

  it("keeps the report of a finished turn when an update pauses the crew before it is saved", async () => {
    const w = world();
    await started(w);
    w.disk.arm(1, Number.POSITIVE_INFINITY);
    reported(w);
    await w.settle();
    w.supervisor["tasks"].get(w.id)?.turn.hold({});
    await recovers(w);
    expect(stuck(w)).toBeUndefined();
    keepsReports(w, [REPORT]);
  });

  it("refuses a report of the next turn while a finished one waits, and keeps both", async () => {
    const w = world();
    await started(w);
    w.disk.arm(1, Number.POSITIVE_INFINITY);
    await reportedAndGoesOn(w);
    const report = () => {
      const runtime = w.supervisor["tasks"].get(w.id);
      if (!runtime) throw new Error("the crewmate is gone");
      return w.supervisor.turns.recordReportFromSession(runtime, NEXT);
    };
    expect(await said(report)).toMatchObject({ code: "SQLITE_FULL" });
    w.disk.clear();
    expect(await said(report)).toBeUndefined();
    w.live().emit({ type: "turn_end", taskId: w.id });
    w.live().emit({ type: "continuation_ended" });
    await recovers(w);
    expect(stuck(w)).toBeUndefined();
    keepsReports(w, [REPORT, NEXT]);
  });

  it("tells whoever cancels when the close fails for a reason that is no refusal", async () => {
    const w = world();
    await started(w);
    await w.supervisor.sessions.stopRuntime(w.id);
    const broken = new Error("the close is broken");
    vi.spyOn(w.supervisor.settling.closing, "closeRecord").mockImplementation(() => {
      throw broken;
    });
    expect(await said(() => WAYS["a cancel"]?.go(w))).toBe(broken);
  });

  it("tells whoever stops a task when its merge approval fails to end for a reason that is no refusal", async () => {
    const w = world();
    await started(w);
    const broken = new Error("the approval is broken");
    vi.spyOn(w.supervisor.settling.approvals, "revokeMergeAuthorization").mockImplementation(() => {
      throw broken;
    });
    expect(await said(() => WAYS["a stop"]?.go(w))).toBe(broken);
  });

  it("ends a task left running with no crewmate on the regular pass", async () => {
    const w = world();
    await started(w);
    // A turn with no message of ours leaves nothing that would start the next one.
    await END["a report of a turn its client began"]?.before?.(w);
    // Its client is gone without a word, so no abort ends the turn it had begun.
    w.live().abort = async () => {};
    await w.supervisor.sessions.stopRuntime(w.id);
    await w.minutes(2);
    expect(stuck(w)).toBeUndefined();
    expect(toldInterrupted(w)).toBe(1);
    expect(stalled(w)).toBeDefined();
  });
});

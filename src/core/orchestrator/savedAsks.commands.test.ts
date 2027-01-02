import { softHoldWords } from "@shared/holds";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { describe, expect, it, vi } from "vitest";
import {
  setup as batchedProject,
  failed,
  passed,
  REPO,
} from "../../../tests/helpers/batchesHarness";
import { freshDatabase } from "../../../tests/helpers/database";
import { deferred } from "../../../tests/helpers/deferred";
import { heldTools } from "../../../tests/helpers/fakeSession";
import {
  carriedOut,
  crewCard,
  fakeClockEachTest,
  setup,
  tick,
} from "../../../tests/helpers/firstmateHarness";
import { inSeatCommands } from "../axi/appToolWords";
import { LEFTOVER_LOOK_MS } from "../batches/leftovers";
import type { CrewMachines } from "../placed/crewMachines";
import { savedAskNotDoneSaid } from "../tasks/savedAskLine";
import type { TaskService } from "../tasks/taskService";

fakeClockEachTest();

// The captain's words: "you took some really long turns. were there some
// blocking operations? we should try to make all operations for first mate
// non-blocking to avoid stuck like that". A move and a held batch's answer
// each answer while what they wait on has not, on the first mate's own tools,
// record and inbox; only the other computer and the project's host stand in.

const MINI = "mini-device";
const ASKED = "do it";

/** The app with a started task and a Mac mini that says what it serves only when the test lets it. */
async function asked(options: Parameters<typeof setup>[0] = {}) {
  const f = setup({ silent: true, ...options });
  await f.agent.converse(ASKED);
  const run = async (name: string, params: Record<string, unknown>) => {
    const tool = heldTools(f.specs[0]).find((each) => each.name === name);
    if (!tool) throw new Error(`Missing ${name}`);
    return (await tool.run(params)).text;
  };
  const endTurn = async () => {
    f.session.emitTurnEnd("Noted.");
    f.session.resolveNextPrompt();
    await tick();
    await tick();
  };
  /** Each turn that told the first mate how a saved ask ended. */
  const told = () =>
    f.session.prompts.filter((each) => each.includes("The answer you were told to wait for"));
  return { ...f, run, endTurn, told };
}

async function withTask({ inReach = () => true }: { inReach?: () => boolean } = {}) {
  const served = deferred<unknown>();
  const machines = {
    computers: () => [MINI],
    nameOf: () => "Mac mini",
    placeOf: () => ({ where: "on Mac mini", name: "Mac mini" }),
    ready: inReach,
    takesMoves: () => true,
    takesNewWork: () => true,
    moveIn: async () => {},
    served: () => served.promise,
  } as unknown as CrewMachines;
  const f = await asked({
    machines,
    seedTasks: [
      {
        id: "export",
        title: "Add a CSV export",
        status: "running",
        model: { provider: "anthropic-claude", id: "claude-opus-5" },
        branch: "fm/task-export",
        worktreeDir: "/work/export",
        sessionFile: "/sessions/export.jsonl",
      },
    ],
  });
  return { ...f, served };
}

describe("a move of a started task", () => {
  it("answers while the other computer does not, and is made once it does", async () => {
    const f = await withTask();
    const text = await f.run("move_task", { task_id: "export", computer: MINI });
    expect(text).toContain("Saved, and carried out behind this answer");
    expect(text).toContain("is starting its move since");
    expect(f.tasks.get("export")?.shape?.computer_move).toBeUndefined();
    await f.endTurn();

    f.served.resolve({ accounts: { has: () => true }, modelAccounts: { has: () => true } });
    await tick();
    expect(f.tasks.get("export")?.shape?.computer_move).toMatchObject({ to: MINI });
    expect(f.settings.getFirstmateSavedAsks()).toEqual([]);
    expect(f.told()).toEqual([]);
  });

  it("is refused in place, saving nothing, when the record alone refuses it", async () => {
    const f = await withTask();
    const text = await f.run("move_task", { task_id: "export", computer: RUNS_ON_THIS_MAC });
    expect(text).toContain("already");
    expect(f.settings.getFirstmateSavedAsks()).toEqual([]);
  });

  it("is told once, with why on the task, when only the other computer could refuse it", async () => {
    const f = await withTask();
    await f.run("move_task", { task_id: "export", computer: MINI });
    await f.endTurn();
    f.served.reject(new Error("it did not answer"));
    await tick();
    await f.endTurn();
    await f.endTurn();
    expect(f.told()).toHaveLength(1);
    // The task's Activity says what did not happen in the reader's language, with why under it.
    const notes = f.tasks.eventsOfKinds("export", ["note"]);
    const [note, ...more] = notes.filter(({ text }) => text.includes("cannot move: "));
    expect(more).toEqual([]);
    expect(note?.data).toMatchObject({ news: true, said: { m: "crewmateMoveCannot" } });
    expect(f.tasks.get("export")?.shape?.computer_move).toBeUndefined();
  });

  /** The mini goes out of reach once the move is recorded, so the move waits and can be cancelled. */
  async function waitingMoves() {
    let asked = () => false;
    const f = await withTask({ inReach: () => !asked() });
    asked = () => f.tasks.get("export")?.shape?.computer_move !== undefined;
    const answer = () =>
      f.served.resolve({ accounts: { has: () => true }, modelAccounts: { has: () => true } });
    return { ...f, answer };
  }

  it("is made and then cancelled when it is cancelled before it was made", async () => {
    const f = await waitingMoves();
    await f.run("move_task", { task_id: "export", computer: MINI });
    const text = await f.run("move_task", { task_id: "export", cancel: true });
    expect(text).toContain("Saved, and carried out behind this answer, after what was asked");
    await f.endTurn();
    f.answer();
    await vi.waitFor(() => expect(f.settings.getFirstmateSavedAsks()).toEqual([]));
    expect(f.tasks.get("export")?.shape?.computer_move).toBeUndefined();
    expect(f.told()).toEqual([]);
  });

  it("is cancelled again by a cancel asked after it, the same words as the one before it", async () => {
    const f = await waitingMoves();
    f.answer();
    await f.run("move_task", { task_id: "export", computer: MINI });
    await vi.waitFor(() => expect(f.settings.getFirstmateSavedAsks()).toEqual([]));
    expect(f.tasks.get("export")?.shape?.computer_move).toMatchObject({ to: MINI });

    const given = await Promise.all([
      f.run("move_task", { task_id: "export", cancel: true }),
      f.run("move_task", { task_id: "export", computer: MINI }),
      f.run("move_task", { task_id: "export", cancel: true }),
      f.run("move_task", { task_id: "export", cancel: true }),
    ]);
    expect(given.map((text) => text.startsWith("Saved"))).toEqual([true, true, true, false]);
    expect(given[3]).toContain("Nothing new was saved");
    await vi.waitFor(() => expect(f.settings.getFirstmateSavedAsks()).toEqual([]));
    expect(f.tasks.get("export")?.shape?.computer_move).toBeUndefined();
  });
});

describe("a merge the record alone refuses", () => {
  it("is refused in place, saving nothing, while a part is still open", async () => {
    const f = await asked({
      seedTasks: [
        { id: "export", title: "Add a CSV export", status: "idle", branch: "fm/task-export" },
        { id: "part", title: "Quote the commas", status: "queued", parentId: "export" },
      ],
    });
    const text = await f.run("settle_task", {
      task_id: "export",
      mode: "land",
      closing_sentence: "The export writes a CSV file.",
    });
    expect(text).toContain('"Quote the commas"');
    expect(f.settings.getFirstmateSavedAsks()).toEqual([]);
    await f.endTurn();
    expect(f.told()).toEqual([]);
  });
});

describe("a close only Git can refuse", () => {
  it("keeps why on the task without the words that tell the first mate what to run", () => {
    const why = "Cannot close: its work is not merged.";
    const text = `${why} ${inSeatCommands(softHoldWords("proof", "firstmate"))}`;
    expect(savedAskNotDoneSaid("close", { text })).toEqual({
      m: "taskSavedAskNotClosed",
      a: { why },
    });
  });
});

describe("a close the captain's own words ask", () => {
  const settle = { task_id: "export", mode: "done", captain_words: "turn", quote: ASKED };
  const sentence = "The CSV export is finished.";
  const finished = { id: "export", title: "Add a CSV export", status: "idle" } as const;
  const kept = (tasks: TaskService) =>
    tasks
      .eventsOfKinds("export", ["note"])
      .filter(({ data }) => (data?.said as { m?: string })?.m === "recordNoteClosedOnYourWords");

  it("is saved with those words, and the task keeps them once it closed", async () => {
    const f = await asked({ seedTasks: [finished] });
    const text = await f.run("settle_task", { ...settle, closing_sentence: sentence });
    expect(text).toContain("Saved, and carried out behind this answer");
    await f.endTurn();
    expect(f.tasks.get("export")?.status).toBe("done");
    expect(kept(f.tasks)).toMatchObject([{ data: { said: { a: { words: ASKED } } } }]);
    expect(f.told()).toEqual([]);
  });

  it("is refused in place, saving nothing, when the quote is not in them", async () => {
    const f = await asked({ seedTasks: [finished] });
    const wrong = { ...settle, quote: "close it", closing_sentence: sentence };
    expect(await f.run("settle_task", wrong)).toContain("is not in the captain's words");
    expect(f.settings.getFirstmateSavedAsks()).toEqual([]);
  });

  it("keeps those words in the next run when the app closed before the task did", async () => {
    const db = freshDatabase();
    const f = await asked({ db, seedTasks: [finished] });
    await f.run("settle_task", { ...settle, closing_sentence: sentence });
    const saved = f.settings.getFirstmateSavedAsks();
    f.agent.dispose();
    await tick();
    f.tasks.close("export", { status: "done", reason: "settled", actor: "firstmate" });
    f.settings.setFirstmateSavedAsks(saved.map((ask) => ({ ...ask, took: "export" })));

    const next = setup({ db, silent: true });
    next.agent.startDeliveryAtBoot();
    await carriedOut(next);
    expect(kept(next.tasks)).toMatchObject([{ data: { said: { a: { words: ASKED } } } }]);
  });
});

describe("another attempt whose app closed before the one it replaces did", () => {
  /** The app closed after the new attempt was filed, and after `closed` too where a case says so. */
  async function nextRun(closed?: (tasks: TaskService) => void) {
    const shape = { kind: "fix", kind_source: "firstmate:declared" } as const;
    const f = setup({
      silent: true,
      seedCards: [crewCard("card-first", "first", "Comma or tab?", "<p>Which one?</p>")],
      seedTasks: [
        { id: "first", title: "Add a CSV export", status: "idle", outcome: "Done.", shape },
        {
          id: "check",
          title: "Review the CSV export",
          status: "idle",
          parentId: "first",
          shape: { kind: "review", kind_source: "host:review" },
        },
        {
          id: "second",
          title: "Add a CSV export",
          status: "queued",
          startPolicy: "on-request",
          shape: {
            ...shape,
            escalate_from: "first",
            escalation: { from: "first", attempt: 2, floor: "premium" },
          },
        },
      ],
    });
    f.settings.setFirstmateSavedAsks([
      {
        id: "ask",
        key: "spawn",
        tool: "spawn_crewmate",
        params: {},
        on: { task: "first" },
        kind: "replace",
        command: "spawn_crewmate",
        given: "{}",
        asks: [],
        askedAt: 1,
        took: "second",
        turn: { messages: [], read: [], sourcesRead: [], toldChoices: [] },
      },
    ]);
    closed?.(f.tasks);
    f.agent.startDeliveryAtBoot();
    expect(await carriedOut(f)).toBeUndefined();
    expect(f.tasks.get("first")).toMatchObject({ status: "dropped", closedReason: "superseded" });
    expect(f.tasks.get("check")).toMatchObject({ status: "dropped", closedReason: "superseded" });
    expect(f.supervisor.cards.get("card-first")).toBeUndefined();
    expect(f.tasks.eventsOfKinds("second", ["escalated"])).toHaveLength(1);
    expect(f.tasks.get("second")).toMatchObject({ status: "open" });
  }

  it("closes the replaced attempt in the next run, with its card and review, and tells nobody", () =>
    nextRun());

  it("takes down the card and the review of one closed while its pull request was still closing", () =>
    nextRun((tasks) =>
      tasks.close("first", { status: "dropped", reason: "superseded", actor: "captain" }),
    ));
});

describe("a held batch's answer", () => {
  /** Batch #31 held for a failed check, while a pass that sends something keeps the project's line. */
  async function held() {
    const db = freshDatabase();
    const project = batchedProject(undefined, { db });
    project.approve({
      taskId: "t-parser",
      branch: "inf/parser-dates",
      head: "5f0c2a9e41b7d3c8a6e2f9b0d4c1a7e3b8f6d2c0",
      title: "fix(parser): read dates with a time zone",
      body: "- Dates with a time zone are read as written.",
      at: 1_000,
    });
    await project.pass();
    project.host.report([passed("lint"), failed("build")]);
    await project.pass();
    const { head } = project.open();
    const f = await asked({ db });
    f.agent.bindAppDispatch(async (channel, args) => {
      if (channel !== "inf:repos:batch-answer") return [] as never;
      const [repoId, answer] = args as Parameters<typeof project.batches.answerOrThrow>;
      return (await project.batches.answerOrThrow(repoId, answer)) as never;
    });
    project.advance(LEFTOVER_LOOK_MS);
    const letGo = project.holdPasses();
    const passing = project.pass();
    await tick();
    const answer = (version: string) =>
      f.run("app_change", {
        action: "project-batch-answer",
        value: { repoId: REPO, answer: { action: "try-again", head: version } },
        evidence: ASKED,
      });
    return { ...f, project, head, answer, letGo, passing };
  }

  it("answers while the project's batches are busy, and takes effect once they are free", async () => {
    const f = await held();
    const text = await f.answer(f.head);
    expect(text).toContain("Saved, and carried out behind this answer");
    expect(text).toContain("is answering its held batch since");
    expect(f.project.open().hold).toBeDefined();
    await f.endTurn();

    f.letGo();
    await f.passing;
    await tick();
    expect(f.project.record().open?.hold).toBeUndefined();
    expect(f.settings.getFirstmateSavedAsks()).toEqual([]);
    expect(f.told()).toEqual([]);
  });

  it("is told once, answering nothing, when the batch moved on before its turn", async () => {
    const f = await held();
    await f.answer(f.head);
    await f.endTurn();
    const { open: _open, ...ended } = f.project.record();
    f.project.repos.recordBatch(REPO, ended);
    f.letGo();
    await f.passing;
    await tick();
    for (let turn = 0; turn < 3; turn += 1) await f.endTurn();
    expect(f.told()).toHaveLength(1);
    expect(f.told()[0]).toContain("batch");
    expect(f.settings.getFirstmateSavedAsks()).toEqual([]);
    expect(f.project.record().goesUp).toBeUndefined();
  });

  it("is refused in place, saving nothing, for a version the record no longer holds", async () => {
    const f = await held();
    const text = await f.answer("0".repeat(40));
    expect(text).not.toContain("Saved");
    expect(f.settings.getFirstmateSavedAsks()).toEqual([]);
    f.letGo();
    await f.passing;
  });
});

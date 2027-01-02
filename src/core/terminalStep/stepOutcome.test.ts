import type { DeviceView } from "@shared/devices";
import type { RequiredAction } from "@shared/requiredActions";
import {
  TERMINAL_STEP_ENDED_ORDER,
  TERMINAL_STEP_ORDER,
  TERMINAL_STEP_START_ORDER,
  type TerminalStepResult,
} from "@shared/terminalStep";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { asAView } from "../askedFromAView";
import { STEP_TERMINAL_OPENED, TERMINAL_STEP } from "../connection/terminalStepCompatibility";
import { REQUIRED_ACTION_TERMINAL } from "../orchestrator/requiredActionCard";
import { seedTask } from "../tasks/seedTask";
import { startTerminalSteps } from "./startTerminalSteps";

// INF-19812's rules for a step run on another computer
// (docs/required-actions.md, "Opening it" and "The last run"):
//
// 1. The thread says a terminal opened only when that computer said the
//    step's own script started in one; otherwise it says only that the
//    computer was asked, or that none opened.
// 2. Only exit 0 of a step its command completes, or the captain's word,
//    completes a step; any other end brings its card back, saying how the
//    last run ended.
// 3. A start is never sent twice, so no terminal opens long after the press.
//
// This bounded check runs every case on the real task record, card stack and
// Run in Terminal: an Infinitary that says when a terminal opened and one
// from before, every way the start and the run can end, and both ways a step
// completes.

fakeCrewTimersEachTest();

const BUILD_BOX = { id: "dev-1", name: "Build box", kind: "work", system: "linux" };

const STARTS = ["opened", "opened, then its link drops", "none opened", "answer lost", "gone"];
const ENDS: Record<string, TerminalStepResult> = {
  "exit 0": { status: "ran", exit: 0, output: "switched" },
  "exit 3": { status: "ran", exit: 3, output: "error: no flake" },
  closed: { status: "not-run", reason: "closed" },
  "no terminal": { status: "no-terminal" },
};
type Case = {
  says: "says when it opened" | "is older";
  start: string;
  end: string;
  completion: "terminal" | "manual";
};
const CASES: Case[] = (["terminal", "manual"] as const).flatMap((completion) => [
  ...STARTS.flatMap((start) =>
    // A start that opened none has no end of its own, and a computer that is gone tells none.
    (start === "none opened" || start === "gone"
      ? ["no terminal"]
      : ["exit 0", "exit 3", "closed"]
    ).map((end): Case => ({ says: "says when it opened", start, end, completion })),
  ),
  ...Object.keys(ENDS).map((end): Case => ({ says: "is older", start: "asked", end, completion })),
]);

async function played({ says, start, end, completion }: Case) {
  const h = setup(fakeCrewmate());
  const result = ENDS[end] as TerminalStepResult;
  const asked: string[] = [];
  let drops = start === "opened, then its link drops" || start === "answer lost" ? 2 : 0;
  const ask = async (_computer: string, order: string): Promise<unknown> => {
    asked.push(order);
    if (order === TERMINAL_STEP_ORDER) return result;
    if (start === "gone") throw new Error("out of reach");
    if (order === TERMINAL_STEP_START_ORDER) {
      if (start === "answer lost") throw new Error("the link dropped");
      return start === "none opened" ? result : { status: "opened" };
    }
    if (drops-- > 0) throw new Error("the link dropped");
    return result;
  };
  startTerminalSteps({
    homeName: () => "Studio",
    tasks: h.tasks,
    supervisor: h.supervisor,
    devices: { list: () => [BUILD_BOX as unknown as DeviceView] },
    workDevices: {
      ask,
      version: () => ({
        contract: "1.0.0",
        takesWork: true,
        changes: says === "is older" ? [TERMINAL_STEP] : [TERMINAL_STEP, STEP_TERMINAL_OPENED],
      }),
      inReach: () => true,
    },
    standIns: {},
    terminals: {
      start: async () => ({ status: "no-terminal" }),
      ended: async () => ({ status: "unknown" }),
    },
    tell: () => {},
  });
  const rebuild: RequiredAction = {
    id: "rebuild",
    target: "the build box",
    title: "Rebuild the build box's system",
    consequence: "Until then the build box keeps its old system.",
    instructions: ["Run the command."],
    criterion: "The new system runs.",
    prerequisites: [],
    completion:
      completion === "terminal" ? { kind: "terminal" } : { kind: "manual", label: "I checked it" },
    terminal: { command: "sudo rebuild", on: [BUILD_BOX.id] },
  };
  seedTask(h.tasks, { id: "nix-source", title: "Add a flake input", status: "completed" });
  h.tasks.delivery.declareRequiredActions(
    "nix-source",
    { cardId: "card-nix-1", offerId: "offer-1", actions: [rebuild] },
    true,
  );
  const id = h.tasks.listOpen().find((row) => row.delivery?.captainAction)?.id;
  if (!id) throw new Error("the step filed no task");
  await h.supervisor.watch.sweepGates(Date.now());
  const card = () => h.cardStore.listOpen().find((shown) => shown.taskId === id);
  const up = card();
  if (!up) throw new Error("the step's card did not go up");
  asAView(() => h.supervisor.cardActions.act(up.id, REQUIRED_ACTION_TERMINAL), {
    view: BUILD_BOX.id,
  });
  await tick();
  await vi.advanceTimersByTimeAsync(35_000);
  await tick();
  const lines = h.cardStore.messages(up.id).map((line) => line.text);
  const press = () => h.supervisor.cardActions.act(up.id, "confirm");
  return { lines, asked, card, press, task: () => h.tasks.get(id) };
}

describe("what became of a step's command on another computer (bounded check)", () => {
  it.each(CASES)(
    "a computer that $says, the start: $start, the end: $end, completed by: $completion",
    async (which) => {
      const f = await played(which);
      const count = (words: string) => f.lines.filter((line) => line.includes(words)).length;
      const opened = which.start.startsWith("opened");
      expect(count("Opened in your terminal on Build box")).toBe(opened ? 1 : 0);
      expect(count("Asked Build box to open this step")).toBe(
        opened || which.start === "none opened" ? 0 : 1,
      );
      expect(f.asked.filter((order) => order !== TERMINAL_STEP_ENDED_ORDER)).toHaveLength(1);

      const done = which.end === "exit 0" && which.completion === "terminal";
      expect(f.task()?.status).toBe(done ? "done" : "open");
      const last = f.task()?.delivery?.captainAction?.lastRun;
      const result = ENDS[which.end];
      if (which.start === "gone") expect(last?.exit ?? last?.notRun).toBeUndefined();
      else if (result?.status === "ran")
        expect(last).toMatchObject({ exit: result.exit, output: result.output });
      else expect(last?.notRun).toBe(which.end === "closed" ? "closed" : "no-terminal");
      if (done) {
        expect(f.card()).toBeUndefined();
        return;
      }
      expect(f.card()?.body).toContain("data-inf-last-run");
      const lead = f.card()?.actions.find((action) => action.default);
      expect(lead?.label).toBe(which.end === "exit 0" ? "I checked it" : "Run here");
      if (which.end === "exit 0") {
        f.press();
        expect(f.task()?.delivery?.captainAction?.state).toBe("confirmed");
        expect(f.task()?.status).toBe("done");
      }
    },
  );
});

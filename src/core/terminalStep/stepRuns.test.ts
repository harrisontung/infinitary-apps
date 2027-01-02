import type { TerminalStepResult, TerminalStepRun } from "@shared/terminalStep";
import { describe, expect, it } from "vitest";
import { StepRuns } from "./stepRuns";

// docs/required-actions.md, "Opening it": a computer that opens a step for
// its first mate answers the start once the step's script started, or why
// nothing opened, and the end apart, so a repeated or later ask opens nothing twice.

const run = (runId: string): TerminalStepRun => ({
  runId,
  task: "task-1",
  generation: 1,
  title: "Rebuild",
  command: "true",
});

function setup() {
  const asked: { opened: () => void; end: (result: TerminalStepResult) => void }[] = [];
  const runs = new StepRuns((_run, opened) => new Promise((end) => asked.push({ opened, end })));
  return { runs, asked };
}

describe("the steps a computer opened for its first mate", () => {
  it("answers a start once the script started, however often it is asked, and its end apart", async () => {
    const { runs, asked } = setup();
    const starts = [runs.start(run("run-1")), runs.start(run("run-1"))];
    expect(asked).toHaveLength(1);
    asked[0]?.opened();
    expect(await Promise.all(starts)).toEqual([{ status: "opened" }, { status: "opened" }]);
    const end = runs.ended("run-1");
    asked[0]?.end({ status: "ran", exit: 0, output: "done" });
    expect(await end).toEqual({ status: "ran", exit: 0, output: "done" });
    expect(await runs.ended("run-1")).toEqual({ status: "ran", exit: 0, output: "done" });
  });

  it("answers a start with why nothing opened, and knows nothing of a run it never had", async () => {
    const { runs, asked } = setup();
    const start = runs.start(run("run-1"));
    asked[0]?.end({ status: "no-terminal" });
    expect(await start).toEqual({ status: "no-terminal" });
    expect(await runs.ended("run-2")).toEqual({ status: "unknown" });
  });

  it("answers an opening that failed as unknown, never as a lost link", async () => {
    const runs = new StepRuns(() => Promise.reject(new Error("no space left")));
    expect(await runs.start(run("run-1"))).toEqual({ status: "unknown" });
    expect(await runs.ended("run-1")).toEqual({ status: "unknown" });
  });

  it("lets go of old ended runs, never of one still open", async () => {
    const { runs, asked } = setup();
    void runs.start(run("open"));
    for (let at = 0; at < 60; at++) {
      const start = runs.start(run(`run-${at}`));
      asked.at(-1)?.end({ status: "not-run", reason: "closed" });
      await start;
    }
    expect(await runs.ended("run-0")).toEqual({ status: "unknown" });
    expect(await runs.ended("run-59")).toEqual({ status: "not-run", reason: "closed" });
    const open = runs.ended("open");
    asked[0]?.end({ status: "ran", exit: 0, output: "" });
    expect(await open).toMatchObject({ status: "ran" });
  });
});

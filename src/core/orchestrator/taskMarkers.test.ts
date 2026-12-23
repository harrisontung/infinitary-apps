/**
 * A task's markers (INF-16593's approved plan, part task-markers; docs/task-record.md,
 * "A task's markers"): a filer gives a task short strings later work finds
 * it by. A crewmate's file_followup and the first mate's create_task and
 * update_task set them; the tasks tool reads them by key and lists the tasks
 * carrying one marker or any marker under a prefix, and a task closed
 * through replaced_by carries its markers on in the task that replaced it.
 * Each case drives the tools as a model calls them and reads their answers.
 */

import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { firstmateSeat } from "../../../tests/helpers/firstmateTools";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { fileFollowupToolFor } from "../pi/crewmateTaskTools";
import { TASKS_QUERY_TOOL } from "../pi/taskTools";
import { bindTool } from "../session/tools";
import { seedProject } from "../workspace/seedProject";
import type { CrewmateSpec } from "./crewSession";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

/** A crewmate on its first turn in "meter", with its follow-up and tasks tools bound. */
async function crewmate() {
  const h = setup(fakeCrewmate());
  seedProject(h.db, {
    id: "meter",
    name: "meter",
    path: scratchDir("infinitary-meter-"),
    origin: "https://github.com/octo/meter.git",
    delivery: "direct-pr",
  });
  await h.supervisor.intake.commission({
    title: "Sweep the meter's issues",
    intent: intentOf("file a task for each open issue on the meter"),
    repoId: "meter",
  });
  await tick();
  const spec = h.specs.at(-1) as CrewmateSpec;
  const followup = bindTool(fileFollowupToolFor(), spec);
  const tasksTool = bindTool(TASKS_QUERY_TOOL, spec);
  return {
    ...h,
    followup,
    read: async (args: object) => (await tasksTool.run(args as never)).text,
  };
}

describe("a task's markers", () => {
  it("files a crewmate's follow-up with its markers and finds it by each marker, by prefix and by key", async () => {
    const h = await crewmate();
    const filed = await h.followup.run({
      title: "Count the meter's long presses",
      goal: "A long press counts once.",
      why: "Issue 2065 reports long presses counted twice.",
      markers: ["item:2065", "sweep:2026-12"],
    } as never);
    const record = h.tasks.list().find((row) => row.title === "Count the meter's long presses");
    expect(record, filed.text).toBeDefined();
    const key = record?.key as string;

    const exact = await h.read({ marker: "item:2065" });
    expect(exact).toContain(key);
    expect(exact).toContain("item:2065");
    expect(await h.read({ marker_prefix: "sweep:" })).toContain(key);
    expect(await h.read({ marker: "item:206" })).not.toContain(key);
    const byKey = await h.read({ key });
    expect(byKey).toContain("item:2065");
    expect(byKey).toContain("sweep:2026-12");
    expect(h.tasks.timeline(record?.id as string).map((e) => e.text)).toContain(
      "Markers added to this task: item:2065, sweep:2026-12.",
    );
  });

  it("refuses a follow-up whose marker has a space, saying what passes, and files nothing", async () => {
    const h = await crewmate();
    const before = h.tasks.list().length;
    await expect(
      h.followup.run({
        title: "Count the meter's long presses",
        goal: "A long press counts once.",
        why: "Issue 2065 reports long presses counted twice.",
        markers: ["item 2065"],
      } as never),
    ).rejects.toThrow(
      'Nothing was filed. The marker "item 2065" holds a space or a character outside printable ASCII. A marker is 1 to 64 printable ASCII characters with no spaces, such as item:2065.',
    );
    expect(h.tasks.list().length).toBe(before);
  });

  it("sets create_task's markers, replaces them exactly on update_task, and carries them through replaced_by", async () => {
    const { tools, tasks } = await firstmateSeat();
    const tool = (name: string) => {
      const found = tools.find((candidate) => candidate.name === name);
      if (!found) throw new Error(`the first mate serves no ${name}`);
      return found;
    };
    const created = await tool("create_task").run({
      title: "Count the meter's long presses",
      goal: "A long press counts once.",
      markers: ["item:2065", "sweep:2026-12"],
    } as never);
    const first = tasks.list().find((row) => row.title === "Count the meter's long presses");
    expect(first, created.text).toBeDefined();
    const firstKey = (first?.key || first?.id) as string;
    expect(tasks.markersOf(first?.id as string)).toEqual(["item:2065", "sweep:2026-12"]);

    // update_task sets exactly the list it is given.
    await tool("update_task").run({ task: firstKey, markers: ["item:2065"] } as never);
    expect(tasks.markersOf(first?.id as string)).toEqual(["item:2065"]);
    expect(tasks.timeline(first?.id as string).map((e) => e.text)).toContain(
      "Markers taken off this task: sweep:2026-12.",
    );

    await tool("create_task").run({
      title: "Count every press on the meter once",
      goal: "Every press counts once.",
    } as never);
    const second = tasks.list().find((row) => row.title === "Count every press on the meter once");
    const secondKey = (second?.key || second?.id) as string;
    const dropped = await tool("update_task").run({
      task: firstKey,
      drop: true,
      reason: "Folded into the wider press count.",
      replaced_by: secondKey,
    } as never);
    // A drop through replaced_by closes the task as done: the other task carries on its work.
    expect(tasks.get(first?.id as string)?.status, dropped.text).toBe("done");

    const found = (await tool("tasks").run({ marker: "item:2065" } as never)).text;
    expect(found).toContain(secondKey);
    expect(found).toContain(firstKey);
    const live = (await tool("tasks").run({ marker: "item:2065", status: "live" } as never)).text;
    expect(live).toContain(secondKey);
    expect(tasks.select({ marker: "item:2065", status: "live", limit: 100, skip: 0 }).ids).toEqual([
      second?.id,
    ]);
    expect(
      tasks
        .markersFinding([second?.id as string], { marker: "item:2065" })
        .get(second?.id as string),
    ).toEqual([{ marker: "item:2065", from: firstKey }]);
  });

  it("refuses update_task's marker past its room with nothing changed", async () => {
    const { tools, tasks } = await firstmateSeat();
    const tool = tools.find((candidate) => candidate.name === "create_task");
    await tool?.run({
      title: "Count the meter's long presses",
      goal: "A long press counts once.",
    } as never);
    const first = tasks.list().find((row) => row.title === "Count the meter's long presses");
    const update = tools.find((candidate) => candidate.name === "update_task");
    if (!update) throw new Error("the first mate serves no update_task");
    const { text } = (await update.run({
      task: first?.key || first?.id,
      markers: [`item:${"9".repeat(64)}`],
    } as never)) as { text: string };
    expect(text).toContain("Nothing changed.");
    expect(text).toContain("A marker is 1 to 64 printable ASCII characters");
    expect(tasks.markersOf(first?.id as string)).toEqual([]);
  });
});

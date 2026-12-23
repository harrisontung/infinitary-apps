import type { Scenario } from "../mockProvider";
import { isTaskRequest, providerToolCalls, sinceLastUser } from "../providerRequest";

/**
 * A task's markers (docs/task-record.md, "A task's markers"): the crewmate
 * of the task with this title files a follow-up with two markers and one
 * with a marker the app refuses, then reads the tasks tool by one marker,
 * by a prefix and by the follow-up's key. Each batch of tool answers it
 * hears goes on the journey's log, oldest first.
 */
export const MARKERS_TASK_TITLE = "Sweep the meter's open issues";
export const MARKERS_FOLLOWUP_TITLE = "Count the meter's long presses once";

export function taskMarkers(heard: string[][]): Scenario {
  return () =>
    ({ body, isFirstmate, wantsStream, hasToolResults }) => {
      if (!wantsStream || isFirstmate || !isTaskRequest(body, MARKERS_TASK_TITLE)) return undefined;
      const called = providerToolCalls(body).map((call) => call.name);
      const filed = called.filter((name) => name === "file_followup").length;
      const read = called.filter((name) => name === "tasks").length;
      if (filed === 0)
        return {
          calls: [
            {
              name: "file_followup",
              args: {
                title: MARKERS_FOLLOWUP_TITLE,
                goal: "A long press counts once.",
                why: "Issue 2065 reports long presses counted twice.",
                markers: ["item:2065", "item:2071"],
              },
            },
            {
              name: "file_followup",
              args: {
                title: "Count the meter's short presses",
                goal: "A short press counts once.",
                why: "Issue 2072 reports short presses missed.",
                markers: ["item 2072"],
              },
            },
          ],
        };
      if (!hasToolResults) return undefined;
      const { results } = sinceLastUser(body);
      if (read === 0) {
        heard.push(results);
        const key =
          /Filed follow-up ([A-Z][A-Z0-9]*-\d+)/.exec(results.join("\n"))?.[1] ?? "missing";
        return {
          calls: [
            { name: "tasks", args: { marker: "item:2065" } },
            { name: "tasks", args: { marker_prefix: "item:" } },
            { name: "tasks", args: { key } },
          ],
        };
      }
      // The turn's results run on from the follow-ups, so the reads are its last three.
      if (read === 3 && heard.length === 1) heard.push(results.slice(-3));
      return { text: "Filed the follow-up and found it by its markers." };
    };
}

import type { PanelTaskRow } from "@infinitary/contracts";
import { describe, expect, it } from "vitest";
import { board, task } from "../../../tests/helpers/panelTasks";
import { closedGroupsOf, foldedRowsOf, groupOpen, rowsOf } from "./rows";

const noFilter = { query: "", projectId: null };

// Issue 2211: a group left collapsed is found so after a restart, read back
// from the panel's store.
describe("the groups left collapsed", () => {
  it("reads back only the groups that start open, whatever else the store holds", () => {
    expect(closedGroupsOf(["queued", "backlog", "pinned", 7, "waiting"])).toEqual(["queued"]);
    expect(closedGroupsOf({ queued: true })).toEqual([]);
    expect(closedGroupsOf(undefined)).toEqual([]);
  });
});

// Pull request 3037's review: this project lets no decision hide behind a
// fold. By status, a question lists in Waiting on you or, pinned, in Pinned,
// and neither folds, whatever an earlier version saved.
describe("folding the groups by status", () => {
  const kinds = [
    { waitingCardId: "c1" },
    { status: "active" },
    { status: "open" },
    { status: "open", startPolicy: "on-request" },
    { status: "done", closedAt: 1 },
  ] as const satisfies readonly Partial<PanelTaskRow>[];
  const states = kinds.flatMap((kind) => [kind, { ...kind, pinnedAt: 1 }]);

  it("never hides a task waiting on you: every board of 3 tasks in the ten states without parents, every saved fold", () => {
    const folds = ["pinned", "waiting", "working", "queued", "backlog", "landed"] as const;
    const saved = Array.from({ length: 2 ** folds.length }, (_, mask) =>
      folds.filter((_group, at) => mask & (1 << at)),
    );
    let questions = 0;
    for (const a of states)
      for (const b of states)
        for (const c of states) {
          const tasks = [a, b, c].map((state, at) => task({ ...state, id: `t${at}` }));
          const rows = rowsOf(board({ tasks }), noFilter);
          const asking = tasks.filter((t) => t.waitingCardId).map((t) => t.id);
          for (const stored of saved) {
            const closed = new Set(closedGroupsOf(stored));
            const listed = [...rows].flatMap(([group, all]) => {
              const open = groupOpen(group, closed, new Set());
              return (open ? all : foldedRowsOf(group, all)).map((row) => row.task.id);
            });
            expect(listed, `${JSON.stringify([a, b, c])} ${stored}`).toEqual(
              expect.arrayContaining(asking),
            );
            questions += asking.length;
          }
        }
    expect(questions).toBeGreaterThan(0);
  });
});

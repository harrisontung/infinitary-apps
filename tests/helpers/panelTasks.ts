import type { PanelProject, PanelTaskBoard, PanelTaskRow } from "@infinitary/contracts";

export function task(overrides: Partial<PanelTaskRow> = {}): PanelTaskRow {
  return {
    id: "t1",
    key: "FI3-12",
    projectId: "proj-r1",
    parentId: null,
    kind: "work",
    title: "Ship the row chrome",
    goal: null,
    priority: 2,
    status: "active",
    activity: "idle",
    closedReason: null,
    startPolicy: "when-ready",
    flags: { blocked: false, held: false, needsYou: false, ready: true },
    blockedBy: [],
    children: { total: 0, closed: 0 },
    assignee: null,
    model: null,
    repo: null,
    outcomeSummary: null,
    waitingCardId: null,
    createdAt: 0,
    updatedAt: 1,
    startedAt: null,
    closedAt: null,
    ...overrides,
  };
}

export function project(overrides: Partial<PanelProject> = {}): PanelProject {
  return {
    id: "proj-r1",
    key: "FI3",
    name: "firstmate-3000",
    repo: { name: "firstmate-3000" },
    archived: false,
    counts: { needsYou: 0, waitingOnYou: 0, open: 0, active: 1, doneRecent: 0 },
    ...overrides,
  };
}

export function board(overrides: Partial<PanelTaskBoard> = {}): PanelTaskBoard {
  return { seq: 1, at: 1, projects: [project()], tasks: [task()], ...overrides };
}

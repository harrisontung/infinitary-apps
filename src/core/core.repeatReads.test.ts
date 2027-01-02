import { rmSync } from "node:fs";
import type { Card } from "@shared/cards";
import Database from "better-sqlite3";
import { afterEach, expect, it, vi } from "vitest";
import { overlapsBackgroundWork } from "../../tests/helpers/backgroundEnds";
import { fakeHost, startCore } from "../../tests/helpers/bootedCore";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import type { Core } from "./index";
import { catalogRefreshesSettled } from "./pi/modelRuntime";
import { CardStore } from "./storage/cardStore";
import { openDatabase } from "./storage/db";
import { seedTask } from "./tasks/seedTask";
import { TaskService } from "./tasks/taskService";

// Boots the whole core once, on the same budget as the other whole-core boots.
vi.setConfig({ testTimeout: 60_000 });

let core: Core | undefined;
let userDataDir = "";

afterEach(async () => {
  vi.restoreAllMocks();
  await core?.dispose();
  core = undefined;
  await catalogRefreshesSettled();
  vi.unstubAllEnvs();
  rmSync(userDataDir, { recursive: true, force: true });
});

function card(id: string, taskId: string, title: string): Card {
  return {
    id,
    taskId,
    author: "crewmate",
    priority: 30,
    title,
    meta: "crewmate",
    body: `<p>${title}.</p>`,
    actions: [],
    status: "ready",
    createdAt: 1,
  };
}

/** A small record written through the app's own writers before the home opens it. */
function seedRecord(dir: string): void {
  const db = openDatabase(dir);
  const tasks = new TaskService({ db, strict: true });
  const cards = new CardStore(db);
  seedTask(tasks, { id: "closed", title: "Trim the release checklist", status: "idle" });
  tasks.capture.openAsk({ id: "closed-ask", text: "Trim the release checklist." });
  tasks.capture.attachAsk("closed-ask", "closed", "tool:spawn_task");
  tasks.capture.closeAsk("closed-ask", "closed");
  tasks.note("closed", "Removed the two duplicate steps.", { news: false });
  cards.upsert(card("closed-card", "closed", "The checklist is trimmed"));
  cards.appendMessage({ cardId: "closed-card", who: "captain", text: "Looks good." });
  cards.resolve("closed-card", "merge");
  tasks.capture.markAnswered("closed-ask", "closed-card");
  tasks.close("closed", { status: "done", reason: "merged", actor: "host" });

  seedTask(tasks, { id: "upload", title: "Fix the upload retry", status: "idle" });
  tasks.note("upload", "Found the retry that never waits.", { news: false });
  cards.upsert(card("upload-card", "upload", "Which retry limit should stay"));
  cards.appendMessage({ cardId: "upload-card", who: "captain", text: "Keep three." });

  seedTask(tasks, { id: "plan", title: "Ship the export plan", status: "idle" });
  for (const part of ["export", "import"]) {
    seedTask(tasks, {
      id: `plan-${part}`,
      title: `Build the ${part} step`,
      status: "idle",
      parentId: "plan",
    });
    tasks.note(`plan-${part}`, `Started the ${part} step.`, { news: false });
  }
  // Work that starts once the upload fix closes: the ready sweep's
  // approval query returns it.
  seedTask(tasks, {
    id: "after",
    title: "Announce the upload fix",
    status: "queued",
    blockedBy: ["upload"],
  });
  db.close();
}

// Outside issue #2091: on a large record, every repeated task-detail read and
// the ready sweep's approval query prepared its SQLite statements again, and
// SQLite's prepare took a fifth to three fifths of each read (INF-15502's lab). Count
// the statements a repeated read prepares, not its time, and read different
// tasks and a new row through the same statements so reuse never returns an
// old result or binding.
it("prepares no statement on a repeated task-detail read or ready sweep", async () => {
  overlapsBackgroundWork("it reads the ready tasks before the app's queue tries to start them");
  vi.stubEnv("PI_OFFLINE", "1");
  userDataDir = scratchDir("core-repeat-reads-");
  seedRecord(userDataDir);
  core = await startCore(fakeHost(userDataDir).host);
  core.services.ticker.stop();
  const { taskProtocol, tasks } = core.services;
  const read = () => ({
    closed: taskProtocol.detail("closed"),
    upload: taskProtocol.detail("upload"),
    plan: taskProtocol.detail("plan"),
    after: taskProtocol.detail("after"),
    ready: tasks.graph.listReady().map((record) => record.id),
  });
  const first = read();

  const prepare = vi.spyOn(Database.prototype, "prepare");
  const again = read();
  const preparedAgain = prepare.mock.calls.map(([sql]) => sql);
  prepare.mockRestore();
  expect(preparedAgain).toEqual([]);

  for (const id of ["closed", "upload", "plan", "after"] as const) {
    expect(again[id].events).toEqual(first[id].events);
    expect(again[id].cards).toEqual(first[id].cards);
  }
  expect(again.closed.cards.map((each) => each.title)).toEqual(["The checklist is trimmed"]);
  expect(again.upload.cards.map((each) => each.title)).toEqual(["Which retry limit should stay"]);
  expect(again.closed.asks.map((ask) => ask.text)).toEqual(["Trim the release checklist."]);
  expect(again.upload.asks).toEqual([]);
  expect(again.plan.parts?.map((part) => part.id)).toEqual(["plan-export", "plan-import"]);
  const part = (id: string) => `${tasks.get(id)?.key}, a part of this task`;
  expect(again.plan.activityLog.flatMap((row) => (row.from ? [row.text] : []))).toEqual([
    `${part("plan-export")}, was filed.`,
    `${part("plan-export")}, started.`,
    `${part("plan-import")}, was filed.`,
    `${part("plan-import")}, started.`,
  ]);
  expect(again.after.blockedBy).toEqual([tasks.get("upload")?.key]);
  expect(again.ready).toEqual(["upload", "plan", "plan-export", "plan-import"]);

  tasks.note("upload", "The retry now waits a second.", { news: false });
  expect(taskProtocol.detail("upload").events.map((event) => event.text)).toContain(
    "The retry now waits a second.",
  );
  expect(taskProtocol.detail("closed").events).toEqual(first.closed.events);
  tasks.close("upload", { status: "done", reason: "merged", actor: "host" });
  expect(tasks.graph.listReady().map((record) => record.id)).toEqual([
    "plan",
    "plan-export",
    "plan-import",
    "after",
  ]);
});

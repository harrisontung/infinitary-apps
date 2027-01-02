import { readFileSync, rmSync } from "node:fs";
import { type Card, cardObservationPayloadSchemas } from "@shared/cards";
import type { TaskDetail } from "@shared/tasks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeHost, startCore } from "../../tests/helpers/bootedCore";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import type { Core } from "./index";
import { CardService } from "./orchestrator/cardService";
import { catalogRefreshesSettled } from "./pi/modelRuntime";
import { CardStore } from "./storage/cardStore";
import { type AppDatabase, openDatabase } from "./storage/db";
import { seedTask } from "./tasks/seedTask";
import { TaskService } from "./tasks/taskService";

/**
 * Outside request #2092: reading a task's record again must not decode and
 * check card evidence that has not changed, since an open record reads again
 * on every push. One record read checks each observation once, shared by the
 * task's time, timeline and closed cards.
 */

type Story = { title: string; why: string[]; whatChanged: string[]; after: string[] };
// Real story words from a merge card's saved revisions.
const stories = (
  JSON.parse(readFileSync("tests/fixtures/card-revisions/inf-1595-story.json", "utf8")) as {
    revisions: Story[];
  }
).revisions;
const list = (items: string[]) => `<ul>${items.map((item) => `<li>${item}</li>`).join("")}</ul>`;

/**
 * A task's cards written through the app's own writers before the core
 * boots: each revised in answer to the captain's line under it, closed out,
 * seen, and all but the last chosen on.
 */
function seedCards(userDataDir: string, taskId: string): void {
  const db = openDatabase(userDataDir);
  let clock = Date.parse("2026-12-10T17:00:00.000Z");
  const now = () => (clock += 1_000);
  const tasks = new TaskService({ db, now });
  const cards = new CardService({
    now,
    tasks,
    cardStore: new CardStore(db),
    syncCaptainGate: () => {},
    closeAnsweredTask: () => false,
    settleFacts: () => undefined,
    followupNotice: () => undefined,
    broadcastCrewCounts: () => {},
    broadcastEvent: () => {},
    broadcastCards: () => {},
    broadcastThread: () => {},
  });
  seedTask(tasks, {
    id: taskId,
    title: "Reproduce a slow record",
    status: "idle",
    // Otherwise the app's queue would try to start it.
    startPolicy: "on-request",
  });
  for (let c = 0; c < 4; c++) {
    let cardId = "";
    let asked: number | undefined;
    for (let r = 0; r < 3; r++) {
      const story = stories[(c + r) % stories.length] as Story;
      cardId = cards.emitCrewmateCard(
        taskId,
        {
          id: `merge-${c}`,
          title: `${story.title} (${r})`,
          body: [list(story.why), list(story.whatChanged), list(story.after)].join(""),
          actions: [
            { id: "approve", label: "Approve", default: true },
            { id: "hold", label: "Hold" },
          ],
          ...(asked === undefined
            ? {}
            : { reply: `I updated revision ${r - 1}.`, answersMessage: asked }),
        } as never,
        "Reproduce",
      );
      cards.closeOut({ kind: "crewmate", taskId }, "turn-end");
      const shown = cards.get(cardId);
      if (shown?.offerId) cards.seen(cardId, shown.offerId);
      if (r < 2) asked = cards.addMessage(cardId, "captain", `Check revision ${r}.`).id;
    }
    if (c < 3) cards.resolve(cards.get(cardId) as Card, "approve", "approve");
  }
  cards.dispose();
  db.close();
}

const observationsOf = (db: AppDatabase, taskId: string) =>
  (
    db.prepare("SELECT COUNT(*) AS n FROM card_observations WHERE task_id = ?").get(taskId) as {
      n: number;
    }
  ).n;

describe("a task's record and its card evidence (#2092)", () => {
  let core: Core | undefined;
  let userDataDir = "";

  afterEach(async () => {
    await core?.dispose();
    core = undefined;
    await catalogRefreshesSettled();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(userDataDir, { recursive: true, force: true });
  });

  it("checks each card observation once on its first read, and none again while nothing changed", async () => {
    vi.stubEnv("PI_OFFLINE", "1");
    userDataDir = scratchDir("core-detail-evidence-");
    seedCards(userDataDir, "t1");
    core = await startCore(fakeHost(userDataDir).host);
    const booted = core;
    const db = booted.services.recordDatabase;
    const spies = Object.values(cardObservationPayloadSchemas).map((schema) =>
      vi.spyOn(schema, "safeParse"),
    );
    const checks = () => spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
    const read = async () => {
      const before = checks();
      const detail = (await booted.dispatch("inf:tasks:detail", ["t1"])) as TaskDetail;
      return { detail, checked: checks() - before };
    };

    const first = await read();
    expect(first.checked).toBe(observationsOf(db, "t1"));
    expect(first.detail.cards.map((card) => card.state)).toEqual([
      "open",
      "closed",
      "closed",
      "closed",
    ]);
    expect((await read()).checked).toBe(0);

    // A new line under the open card adds observations; only those are checked.
    const before = observationsOf(db, "t1");
    const open = first.detail.cards[0]?.id as string;
    booted.services.supervisor.cards.addMessage(open, "captain", "One more question.");
    const added = observationsOf(db, "t1") - before;
    expect(added).toBeGreaterThan(0);
    expect((await read()).checked).toBe(added);
  }, 60_000);
});

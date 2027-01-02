import type { Page } from "@playwright/test";
import type { LaunchedApp } from "./launch";

/** What a move, a landing or its end says of one task, as its row and `task_changed` carry it. */
export type CrewMoveSaid = {
  executionDeviceId?: string | null;
  sandbox?: { provider: string } | null;
  crewMove?: { from: string; to: string; state: "waiting" | "moving" } | null;
  /** The destination's name, as the record's own move says it. */
  toName?: string;
  working?: boolean;
};

/** Each stand-in board's sequence stays past the home's own, as in view-floor.spec.ts. */
let past = 1_000;
const said = new WeakMap<LaunchedApp, Map<string, CrewMoveSaid>>();

/**
 * Says where the named tasks stand in a move, as the home's own `task_changed`
 * and board would: both pushes are stood in at the window's main process, so
 * the window reads them as the home's.
 */
export async function sayCrewMoves(
  app: LaunchedApp,
  moves: Readonly<Record<string, CrewMoveSaid>>,
): Promise<void> {
  const held = said.get(app) ?? new Map<string, CrewMoveSaid>();
  said.set(app, held);
  for (const [id, move] of Object.entries(moves)) held.set(id, { ...held.get(id), ...move });
  const board = await app.page.evaluate(() => window.infinitary.tasks.board());
  const seq = board.seq + past++;
  const tasks = board.tasks.map((task) => {
    const move = held.get(task.id);
    if (!move) return task;
    const { crewMove, toName, sandbox, working, ...rest } = move;
    const { crewMove: _was, computerMove: _words, ...row } = task;
    return {
      ...row,
      ...rest,
      ...(working ? { activity: "running", workPosture: undefined } : {}),
      ...(sandbox ? { sandbox } : sandbox === null ? { sandbox: undefined } : {}),
      ...(crewMove
        ? {
            crewMove,
            computerMove: {
              from: "",
              to: toName ?? "",
              state: crewMove.state,
              waitingFor: [],
            },
          }
        : {}),
    };
  });
  const events = tasks
    .filter((task) => task.id in moves)
    .map((task) => ({
      type: "task_changed",
      taskId: task.id,
      key: task.key,
      kind: task.kind,
      status: task.status,
      from: task.status,
      activity: task.activity,
      workPosture: task.workPosture,
      tier: task.tier ?? null,
      executionDeviceId: task.executionDeviceId ?? null,
      projectId: task.projectId,
      sandbox: task.sandbox ?? null,
      crewMove: held.get(task.id)?.crewMove ?? null,
      closedReason: null,
      seq,
    }));
  await app.app.evaluate(
    ({ BrowserWindow }, pushes) => {
      const window = BrowserWindow.getAllWindows()[0];
      for (const event of pushes.events) window?.webContents.send("inf:event", event);
      window?.webContents.send("inf:tasks", pushes.board);
    },
    { events, board: { ...board, tasks, seq } },
  );
}

const LAYER = 'canvas[data-crew-layer="near"]';

/** Each crewmate in a move on the stage now, by where its move stands (`data-crew-moves`, stageReadings.ts). */
export async function drawnMoves(page: Page): Promise<Record<string, string>> {
  const drawn = (await page.locator(LAYER).getAttribute("data-crew-moves")) ?? "";
  return Object.fromEntries(
    drawn
      .split(" ")
      .filter(Boolean)
      .map((move) => move.split(/=(.*)/s).slice(0, 2)),
  );
}

/**
 * Keeps each standing the stage draws of one crewmate's move from now on, in
 * order, so a short one is never missed between two readings; "" once it is
 * drawn in none.
 */
export async function watchMove(page: Page, id: string): Promise<() => Promise<string[]>> {
  const watch = await page.locator(LAYER).evaluateHandle((canvas, taskId) => {
    const seen: string[] = [];
    const read = () => {
      const drawn = ((canvas as HTMLElement).dataset.crewMoves ?? "").split(" ");
      const now = drawn.find((move) => move.startsWith(`${taskId}=`))?.slice(taskId.length + 1);
      if ((now ?? "") !== (seen.at(-1) ?? "")) seen.push(now ?? "");
    };
    new MutationObserver(read).observe(canvas, { attributeFilter: ["data-crew-moves"] });
    read();
    return seen;
  }, id);
  return () => watch.evaluate((seen) => [...seen]);
}

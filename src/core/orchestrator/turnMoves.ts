import type { CrewCore } from "./crewCore";
import { leavesTaskAsItWas } from "./crewFacts";
import { isQuietTurn, type TaskRuntime } from "./crewRuntime";

/** A turn's beginning on the record: what it moves, and that the task runs. */
export function turnBegan(
  core: CrewCore,
  task: TaskRuntime,
  inboxIds: number[],
  continuation: boolean,
): void {
  const say = () => {
    if (!isQuietTurn(task)) moveOn(core, task, inboxIds);
    core.options.tasks.turns.setActivity(task.id, "running");
  };
  // A prompt has not gone out yet: refused, its turn ends unrun (`UnsavedWrites.turnLost`).
  if (!continuation) {
    say();
    return;
  }
  // A turn the client began runs whatever the disk says, so its record follows it.
  const began = task.turnStartedAt;
  core.unsaved.attempt(task.id, "turn-began", () => {
    const same = core.tasks.get(task.id) === task && task.turnStartedAt === began;
    if (same && task.turn.busy) say();
  });
}

/** What a turn that moves the task ends: its idle episode, and what its last report declared. */
export function moveOn(core: CrewCore, task: TaskRuntime, inboxIds: number[]): void {
  const { turns } = core.options.tasks;
  // The task moving on its own ends its idle episode (docs/report-sort.md):
  // the clock, the rungs and the host's stall card all go. The one turn
  // that does not is the ladder's own nudge - that turn is the ladder
  // acting, and its episode goes on until something else moves the task.
  if (!isLadderTurn(core, task.id, inboxIds)) {
    turns.endIdle(task.id);
    core.ladder.withdrawStallCard(task.id);
  }
  // Whatever the last report declared about whose turn followed it no
  // longer stands once a turn runs: a delivered input started this one,
  // and its own report says it again if it still holds.
  if (turns.clearDeclaration(task.id)) core.ladder.syncCaptainGate(task.id, core.now());
}

/** Whether each of these rows leaves the task as it was, so a turn that read only them moves nothing. */
export function movesNothing(core: CrewCore, inboxIds: readonly number[]): boolean {
  return inboxIds.every((id) => {
    const row = core.options.inbox.get(id);
    return row !== undefined && leavesTaskAsItWas(row);
  });
}

function isLadderTurn(core: CrewCore, taskId: string, inboxIds: number[]): boolean {
  const record = core.options.tasks.get(taskId);
  if (!record || record.recoveryAt == null) return false;
  // A notice the ladder's nudge carries along is not the task moving: it
  // moves nothing by being read (`leavesTaskAsItWas`), so the episode and
  // its rungs go on (INF-7116, the stall steps climb behind a notice).
  const moving = inboxIds.filter((id) => {
    const row = core.options.inbox.get(id);
    return row === undefined || !leavesTaskAsItWas(row);
  });
  return core.options.tasks.turns.onlyLadderSteers(taskId, moving);
}

import { RESOURCE_MAX_AGE_MS } from "@shared/resources";

/**
 * When a task counts as filling the link of a computer someone uses (the
 * approved plan of INF-24956): for a whole minute answers come at least 100 ms
 * slower than their quiet time, and the task takes at least half of what arrives,
 * in every ten seconds of it: a few seconds' burst can outweigh the whole minute
 * before it, in which answers came late for another reason.
 */
export const LATE_MS = 100;
export const FILLS_LINK_MS = 60_000;
export const TASK_PART = 0.5;
export const PIECE_MS = 10_000;
/**
 * The least a task takes to count, in bytes a second: the speed a download that
 * gives way never goes under (tailscale-helper/pace/control.go), so below it
 * there is nothing a crewmate could give back.
 */
export const LEAST_SPEED = 256 * 1024;

/** What one reading found since the last one. A part that is unknown is absent. */
export type LinkReading = {
  received: number | undefined;
  sent: number | undefined;
  /** How much later than their quiet time answers come. */
  lateMs: number | undefined;
  /** Only a computer that says so, with nobody at another window, is unused. */
  nobodyThere: boolean;
  /** What each task's downloads took of `received`, by the download. */
  downloads: ReadonlyMap<string, { taskId: string; received: number }> | undefined;
};

type Step = {
  overMs: number;
  received: number;
  lateMs: number;
  downloads: NonNullable<LinkReading["downloads"]>;
};

/**
 * How long the link has been full while someone may use the computer: the
 * steps between its readings, back to a whole `FILLS_LINK_MS`. None while
 * answers come in time, more leaves than arrives or nobody is there.
 */
export type LinkStretch = { at: number; read: boolean; full: boolean; steps: readonly Step[] };

const overOf = (steps: readonly Step[]) => steps.reduce((sum, step) => sum + step.overMs, 0);

/**
 * Moves the stretch on by one reading, as `nextGraphicsStretch` does: it grows
 * only by the time between two readings that both found the link full, one
 * straight after the other. A reading that misses a fact neither grows nor ends
 * it, until longer than a reading stays fresh has passed with no fact: a
 * download may have ended meanwhile, so the minute starts over.
 */
export function nextLinkStretch(
  last: LinkStretch | undefined,
  reading: LinkReading,
  at: number,
): LinkStretch | undefined {
  const { received, sent, lateMs, downloads, nobodyThere } = reading;
  if (nobodyThere) return { at, read: true, full: false, steps: [] };
  const overMs = last ? at - last.at : 0;
  const fresh = last && overMs <= RESOURCE_MAX_AGE_MS ? last : undefined;
  if (received === undefined || sent === undefined || lateMs === undefined || !downloads)
    return fresh && { ...fresh, read: false };
  if (lateMs < LATE_MS || received <= sent) return { at, read: true, full: false, steps: [] };
  if (!fresh?.full) return { at, read: true, full: true, steps: [] };
  if (!fresh.read) return { ...fresh, at, read: true };
  const steps = [...fresh.steps, { overMs, received, lateMs, downloads }];
  let over = overOf(steps);
  while (steps[0] && over - steps[0].overMs >= FILLS_LINK_MS) over -= steps.shift()?.overMs ?? 0;
  return { at, read: true, full: true, steps };
}

/** What a computer received while its link was full for a minute: the nearest thing to the link's own speed. */
export function fullSpeed(stretch: LinkStretch | undefined): number | undefined {
  if (!stretch) return undefined;
  const over = overOf(stretch.steps);
  if (over < FILLS_LINK_MS) return undefined;
  return stretch.steps.reduce((sum, step) => sum + step.received, 0) / (over / 1000);
}

/** Whether `taskId` took its part, and enough, over the minute and over every `PIECE_MS` of it. */
function takesThroughout(taskId: string, steps: readonly Step[]): boolean {
  const took = steps.map(({ downloads }) =>
    [...downloads.values()].reduce(
      (sum, one) => sum + (one.taskId === taskId ? one.received : 0),
      0,
    ),
  );
  const enough = (from: number, leastMs: number) => {
    let [overMs, arrived, taken] = [0, 0, 0];
    for (let at = from; at < steps.length && overMs < leastMs; at++) {
      overMs += steps[at]?.overMs ?? 0;
      arrived += steps[at]?.received ?? 0;
      taken += took[at] ?? 0;
    }
    // The last steps are under a piece. With uneven readings they can lie in none, and count only
    // in the whole minute.
    if (overMs < leastMs) return true;
    return taken >= arrived * TASK_PART && taken >= LEAST_SPEED * (overMs / 1000);
  };
  return enough(0, overOf(steps)) && steps.every((_, from) => enough(from, PIECE_MS));
}

/** The task that fills the link, over the last `FILLS_LINK_MS`. */
export type LinkFilled = {
  taskId: string;
  bytesPerSecond: number;
  /** Its share of what arrived, 0 to 1. */
  part: number;
  lateMs: number;
  overMs: number;
  /** The download its crewmate hears of once: the one that took the most, and then that one while it goes on. */
  download: string;
};

export function fillsLink(
  stretch: LinkStretch | undefined,
  last?: LinkFilled,
): LinkFilled | undefined {
  const speed = fullSpeed(stretch);
  if (!stretch || !speed) return undefined;
  const overMs = overOf(stretch.steps);
  const tasks = new Map<string, { received: number; downloads: Map<string, number> }>();
  for (const step of stretch.steps)
    for (const [download, { taskId, received }] of step.downloads) {
      const task = tasks.get(taskId) ?? { received: 0, downloads: new Map() };
      task.received += received;
      task.downloads.set(download, (task.downloads.get(download) ?? 0) + received);
      tasks.set(taskId, task);
    }
  const [most] = [...tasks].toSorted(([, a], [, b]) => b.received - a.received);
  if (!most) return undefined;
  const [taskId, { received, downloads }] = most;
  const seconds = overMs / 1000;
  if (!takesThroughout(taskId, stretch.steps)) return undefined;
  const kept = last?.taskId === taskId && (downloads.get(last.download) ?? 0) > 0;
  const [largest] = [...downloads].toSorted(([, a], [, b]) => b - a);
  return {
    taskId,
    bytesPerSecond: received / seconds,
    // A program's bytes and its port's are read a moment apart.
    part: Math.min(1, received / (speed * seconds)),
    lateMs: stretch.steps.reduce((sum, step) => sum + step.lateMs * step.overMs, 0) / overMs,
    overMs: Math.floor(overMs),
    download: kept ? last.download : (largest?.[0] ?? taskId),
  };
}

import { HERE } from "./deviceNames";
import * as m from "./i18n/messages.generated";
import type { TaskView } from "./tasks";

/**
 * Where a crewmate is moving, said in its summary and after its name; nothing
 * with no move the crew animation draws. `home` is the first mate's
 * computer's name in a window that controls it from another one, and null in
 * that computer's own window, which says this computer.
 */
export function crewMoveWords(
  task: Pick<TaskView, "crewMove" | "computerMove">,
  home: string | null,
): string | undefined {
  const name = task.crewMove && task.computerMove?.to;
  if (!name) return undefined;
  const to = name === HERE.this ? (home ?? m.placeThisComputer()) : name;
  return task.crewMove?.state === "moving" ? m.placeMoving({ to }) : m.placeMovingWaits({ to });
}

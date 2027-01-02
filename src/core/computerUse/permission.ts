/**
 * What the person allowed (docs/computer-use.md, "Who allows what"), which
 * the owner asks right before every call to a tool, so a yes taken back
 * stops the next call.
 */
export type ComputerUsePermission = {
  /** Whether this task has the command at all: computer use is on, here and for it. */
  available(task: string): boolean;
  /** Whether the person lets this task use this app, by its bundle id. */
  app(task: string, bundleId: string): boolean;
  /** Whether the person lets this task bring its window forward and use the pointer and keyboard. */
  pointer(task: string): boolean;
};

/**
 * Nothing in the app can ask the person yet, so nothing is allowed: no task
 * is given the command, and no tool is downloaded or started.
 */
export const NOTHING_ALLOWED: ComputerUsePermission = {
  available: () => false,
  app: () => false,
  pointer: () => false,
};

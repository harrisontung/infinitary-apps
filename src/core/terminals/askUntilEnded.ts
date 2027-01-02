import type { TerminalStepResult } from "@shared/terminalStep";

/** How long to wait before asking again a computer that is out of reach or refused. */
export const ASK_AGAIN_MS = 2000;

/**
 * How a run another computer's service holds ended, asked again however
 * often that computer's link drops; unknown once `goOn` says to stop asking,
 * such as for a computer no longer paired.
 */
export async function askUntilEnded(
  ask: () => Promise<TerminalStepResult>,
  goOn: () => boolean,
  askAgainMs: number = ASK_AGAIN_MS,
): Promise<TerminalStepResult> {
  while (goOn()) {
    try {
      return await ask();
    } catch {
      await new Promise((again) => setTimeout(again, askAgainMs).unref());
    }
  }
  return { status: "unknown" };
}

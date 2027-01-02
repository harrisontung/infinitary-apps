import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The effect a saved ask asks for, told by the writer that makes it
 * (`orchestrator/savedAsks.ts`). The writer calls `effectTook` inside the
 * write that makes the effect, so the record says the ask took effect
 * exactly when the effect is there, wherever the app stops. Outside a saved
 * ask it does nothing.
 */
export type AskEffect =
  /** The task `ref` closed, or its change merged while it stays open. */
  | "close"
  /** The task `ref`'s move was recorded, or its cancel. */
  | "move"
  /** The new task `ref` was filed. */
  | "file"
  /** The answer to project `ref`'s held batch was recorded. */
  | "batch";

type Heard = (effect: AskEffect, ref: string) => void;

const hearing = new AsyncLocalStorage<Heard>();

export function hearingEffects<T>(heard: Heard, work: () => T): T {
  return hearing.run(heard, work);
}

export function effectTook(effect: AskEffect, ref: string): void {
  hearing.getStore()?.(effect, ref);
}

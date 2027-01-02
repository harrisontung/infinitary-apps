import { z } from "zod";
import { SAVED_ASK_KINDS } from "../session/tools";
import type { AskSource } from "./askCapture";
import type { SavedTurn } from "./firstmateTurn";

/**
 * One ask of the first mate's that the app answered and carries out behind
 * that answer (`savedAsks.ts`; docs/saved-data/saved-asks.md).
 */
export const savedAskSchema = z.object({
  id: z.string(),
  /** Names what the command does, as a late command's does (`callOf`). */
  key: z.string(),
  tool: z.string(),
  /** The call's parameters, without the message or source it named. */
  params: z.record(z.string(), z.unknown()),
  on: z.union([z.strictObject({ task: z.string() }), z.strictObject({ project: z.string() })]),
  kind: z.enum(SAVED_ASK_KINDS),
  head: z.string().optional(),
  command: z.string(),
  given: z.string(),
  asks: z.array(z.string()),
  askedAt: z.number(),
  /** What its effect was made on, written by the write that made it: it never runs again. */
  took: z.string().optional(),
  /** The message or source the action named, and what its turn held: its authority when it runs. */
  source: z.custom<AskSource>((value) => typeof value === "object" && value !== null).optional(),
  turn: z.custom<SavedTurn>((value) => typeof value === "object" && value !== null),
});
export type SavedAsk = z.infer<typeof savedAskSchema>;

/** Every ask that can be read; one that cannot never hides the others. */
export function readSavedAsks(value: unknown): SavedAsk[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const parsed = savedAskSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

/** The oldest ask saved on each task: the one being carried out, or next to be. */
export function savedAsksByTask(asks: readonly SavedAsk[]): ReadonlyMap<string, SavedAsk> {
  const oldest = new Map<string, SavedAsk>();
  for (const ask of asks)
    if ("task" in ask.on && !oldest.has(ask.on.task)) oldest.set(ask.on.task, ask);
  return oldest;
}

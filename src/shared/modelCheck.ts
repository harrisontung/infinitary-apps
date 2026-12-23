import { z } from "zod";
import { isCustomApiProvider } from "./customApi.ts";
import { BEDROCK_PROVIDER_ID } from "./providers.ts";

/**
 * Check for new models (INF-8664's approved plan, part 3;
 * docs/model-lists.md, "Checking one account now"): one account's model
 * list read now, on the person's press, sending no model turn.
 */

/**
 * How one account's check ended, as the row says it:
 * - `checked`: the read ran and its answer is in the lists;
 * - `busy`: the account's sign-in is being updated (a sign-in, sign-out or
 *   renewal of its store, or Antigravity's sign-in), so the read waits for
 *   the next allowance reading;
 * - `signed-out`, `timed-out`, `missing` (the provider's program is not on
 *   the computer): why the read could not answer;
 * - `failed`: any other answer, which keeps the lists as they were;
 * - `none`: nothing to check - the account is gone, paused, or its provider
 *   has no free read (Bedrock, custom connections).
 */
export const MODEL_CHECK_OUTCOMES = [
  "checked",
  "busy",
  "signed-out",
  "timed-out",
  "missing",
  "failed",
  "none",
] as const;
export type ModelCheckOutcome = (typeof MODEL_CHECK_OUTCOMES)[number];

/**
 * What a check that read an account's model list found about why a model
 * may be missing (docs/model-lists.md, "Checking one account now"):
 * - `clientVersion`: the Codex client version Codex's list was asked as,
 *   since Codex leaves out every model a newer client needs;
 * - `catalogAt`: when the model catalog Infinitary runs from was published,
 *   since a model it does not define cannot run, however the account offers it;
 * - `cannotRun`: models a Codex account's own list offers that this
 *   catalog does not define, present only when that list was read;
 * - `failsWithChatGpt`: models a Codex account's list offers that the
 *   catalog leaves out on purpose, since they always fail for a ChatGPT
 *   account, so a newer catalog will not bring them.
 */
export const modelCheckListSchema = z.object({
  clientVersion: z.string().max(40).optional(),
  catalogAt: z.number().optional(),
  cannotRun: z
    .array(z.object({ id: z.string().max(200), name: z.string().max(200).optional() }))
    .max(200)
    .optional(),
  failsWithChatGpt: z
    .array(z.object({ id: z.string().max(200), name: z.string().max(200).optional() }))
    .max(200)
    .optional(),
});
export type ModelCheckList = z.infer<typeof modelCheckListSchema>;

export const modelCheckSchema = z.object({
  outcome: z.enum(MODEL_CHECK_OUTCOMES),
  /** Only on a `checked` answer for an account Infinitary runs through its own catalog. */
  list: modelCheckListSchema.optional(),
});
export type ModelCheck = z.infer<typeof modelCheckSchema>;

/**
 * Whether a provider's accounts can be checked with no send the person
 * approves: Bedrock's check sends a request per model, which AWS may bill,
 * and a custom connection's listing sends the person's key to their server.
 */
export function checksModelsFree(providerId: string): boolean {
  return providerId !== BEDROCK_PROVIDER_ID && !isCustomApiProvider(providerId);
}

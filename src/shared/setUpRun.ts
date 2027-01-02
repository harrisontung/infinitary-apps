import { z } from "zod";
import { HOME_STEPS, homeAtRefusedSchema, homeAtStartedSchema } from "./homeAt";
import { joinAtRefusalSchema, reachSchema } from "./joinByAddress";
import { remoteLoginAddressSchema, remoteLoginPasswordQuestionSchema } from "./remoteLogin";
import { joinRefusalSchema } from "./thisMac";

/**
 * The one setup of a first mate on another computer this app runs at a time
 * (docs/first-launch.md, "Setting it up from here"), as the shell holds it
 * (`src/main/setUpRun.ts`) and every window draws it. It carries facts and
 * never words, so each window says them in its own language, and never the
 * password, which one request carries once.
 */

/** Why it stopped, which `SetUpThere` words. */
export const setUpStopSchema = z.discriminatedUnion("of", [
  /** One of the first five steps, as `homeAt` refused it; `worksFor` names the kept first mate the account works for. */
  z.strictObject({
    of: z.literal("setup"),
    refused: homeAtRefusedSchema
      .omit({ home: true, own: true })
      .extend({ worksFor: z.string().min(1).max(128).optional() }),
  }),
  /** Cancel after the first mate there started. */
  z.strictObject({ of: z.literal("running") }),
  /** It started, and did not open there in time. */
  z.strictObject({ of: z.literal("not-open") }),
  /** It gave no link to connect with. */
  z.strictObject({
    of: z.literal("link"),
    refused: joinAtRefusalSchema,
    reach: reachSchema.optional(),
    worksFor: z.string().min(1).max(128).optional(),
  }),
  /** It gave a link, and this computer did not join with it. */
  z.strictObject({ of: z.literal("join"), refused: joinRefusalSchema }),
]);
export type SetUpStop = z.infer<typeof setUpStopSchema>;

const run = {
  /** Which run it is: an answer names it, so one given late reaches no later run. */
  id: z.string().min(1).max(64),
  /** The address as asked, with its port. */
  address: remoteLoginAddressSchema,
};
const name = z.string().min(1).max(255);

export const setUpRunSchema = z.discriminatedUnion("at", [
  z.strictObject({
    ...run,
    at: z.literal("key"),
    asks: z.string().min(1).max(255),
    line: z.string().min(1).max(160),
  }),
  z.strictObject({
    ...run,
    at: z.literal("password"),
    question: remoteLoginPasswordQuestionSchema,
  }),
  z.strictObject({ ...run, at: z.literal("account"), name }),
  /** Infinitary already runs there, at `there`: connect to it instead. */
  z.strictObject({ ...run, at: z.literal("runs"), name, there: z.string().min(1).max(255) }),
  z.strictObject({
    ...run,
    at: z.literal("working"),
    step: z.enum(HOME_STEPS),
    name,
    sentMb: z.number().int().positive().optional(),
    cancelling: z.literal(true).optional(),
    started: homeAtStartedSchema.optional(),
  }),
  z.strictObject({
    ...run,
    at: z.literal("stopped"),
    step: z.enum(HOME_STEPS),
    name,
    why: setUpStopSchema,
    /** Something there changed before it stopped: no window says nothing changed. */
    changed: z.boolean(),
    /** The first mate there was started, and keeps running. */
    started: homeAtStartedSchema.optional(),
  }),
  /** Joined the kept list, unshown, as `firstMate`. */
  z.strictObject({
    ...run,
    at: z.literal("ready"),
    firstMate: z.string().min(1).max(64),
    name,
  }),
]);
export type SetUpRun = z.infer<typeof setUpRunSchema>;
export type SetUpWorking = Extract<SetUpRun, { at: "working" }>;

/** What a window asks of the run; `run` names the one it drew. */
export const setUpAskSchema = z.discriminatedUnion("do", [
  z.strictObject({ do: z.literal("start"), address: remoteLoginAddressSchema }),
  z.strictObject({ do: z.literal("key"), run: run.id, line: z.string().min(1).max(160) }),
  z.strictObject({
    do: z.literal("password"),
    run: run.id,
    password: z.string().min(1).max(1024),
  }),
  z.strictObject({ do: z.literal("account"), run: run.id }),
  z.strictObject({ do: z.literal("again"), run: run.id }),
  z.strictObject({ do: z.literal("cancel"), run: run.id }),
  /** Done with it: Back, Stay, or leaving the welcome screen, which stops one under way as Cancel does. */
  z.strictObject({ do: z.literal("leave"), run: run.id }),
  /** Whether a window draws it, so its end is not notified as well. */
  z.strictObject({ do: z.literal("watch"), on: z.boolean() }),
]);
export type SetUpAsk = z.infer<typeof setUpAskSchema>;

export type SetUpJoinRefusal = z.infer<typeof joinRefusalSchema>;

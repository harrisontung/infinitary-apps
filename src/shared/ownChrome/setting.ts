import { z } from "zod";
import { USE_ON_MAX } from "../accountUseOn";
import * as m from "../i18n/messages.generated.ts";
import { normalizePrivateSite } from "../privateSites";

/**
 * What the person chose about their own Chrome on one computer
 * (docs/task-browser.md, "The person's own Chrome"), as Settings reads and
 * changes it. Each computer keeps its own record, so nothing here names a
 * default for another.
 */

/** Where a task's tabs go in the person's Chrome: a group in the window they use, or a window of the task's own. */
export const OWN_CHROME_TABS = ["group", "window"] as const;
export type OwnChromeTabs = (typeof OWN_CHROME_TABS)[number];

/** The longest name the person gives one of their Chrome profiles. */
export const PROFILE_NAME_MAX = 60;

/**
 * One Chrome profile the person added the extension to. A task uses one
 * Chrome, so at most one is `on`; `open` says its extension is joined now.
 */
export const ownChromeProfileSchema = z.object({
  id: z.number().int().positive(),
  /** What the person calls it; none until they name it. */
  name: z.string().max(PROFILE_NAME_MAX).optional(),
  on: z.boolean(),
  open: z.boolean(),
});
export type OwnChromeProfile = z.infer<typeof ownChromeProfileSchema>;

/** The most sites that may ask first; more is refused, never cut. */
export const ASKS_FIRST_MAX = 200;

const siteSchema = z.string().min(1).max(253);
/** Use on here may be empty: no project ticked, so no task uses their Chrome. Null is every project. */
const useOnSchema = z.array(z.string().min(1).max(128)).max(USE_ON_MAX).nullable();

export const ownChromeSettingSchema = z.object({
  on: z.boolean(),
  useOn: useOnSchema,
  tabs: z.enum(OWN_CHROME_TABS),
  asksFirst: z.array(siteSchema).max(ASKS_FIRST_MAX),
});
export type OwnChromeSetting = z.infer<typeof ownChromeSettingSchema>;

/**
 * How the way to the person's Chrome stands while the switch is on:
 * `waiting` until an extension joined once, then `connected`, or why not now:
 * `other-profile` where only a profile that is not on is open, and
 * `no-profile` where the person turned each of them off; `no-key` while the
 * computer's secret store holds back the app's key.
 */
export const OWN_CHROME_LINKS = [
  "waiting",
  "connected",
  "closed",
  "no-extension",
  "other-version",
  "not-trusted",
  "other-profile",
  "no-profile",
  "no-key",
] as const;
export type OwnChromeLinkState = (typeof OWN_CHROME_LINKS)[number];

export const ownChromeViewSchema = ownChromeSettingSchema.extend({
  link: z.enum(OWN_CHROME_LINKS).optional(),
  /** The Chrome profiles the extension joined from, in the order they did; absent for none. */
  profiles: z.array(ownChromeProfileSchema).optional(),
  /** The next extension to prove itself joins. */
  adding: z.literal(true).optional(),
  /** The connected Chrome's version. */
  version: z.string().max(40).optional(),
  /** The organization turned it off there, whatever the switch says. */
  organization: z.literal(true).optional(),
  /** Why it cannot be turned on there: no Google Chrome, or a build whose extension has no store page yet. */
  cannot: z.enum(["no-chrome", "not-listed"]).optional(),
  /** The person's other programs can read the app's key to the extension there, which the consent says. */
  keyOpen: z.literal(true).optional(),
  /** It was turned off while Chrome was closed, so the extension is still in it, where it does nothing. */
  left: z.literal(true).optional(),
});
export type OwnChromeView = z.infer<typeof ownChromeViewSchema>;

const profileId = z.number().int().positive();

/** One press in the box, each naming only what it changes, so two windows never undo each other's. */
export const ownChromeChangeSchema = z.discriminatedUnion("kind", [
  /** Add to Chrome: on, and the store's page in the person's Chrome; again while it waits. */
  z.object({ kind: z.literal("on") }),
  z.object({ kind: z.literal("off") }),
  /** Lets one more profile's extension join, and opens the store's page in the person's Chrome. */
  z.object({ kind: z.literal("add-profile") }),
  /** On makes that profile the one tasks use. */
  z.object({ kind: z.literal("use-profile"), id: profileId, on: z.boolean() }),
  /** An empty name is none. */
  z.object({
    kind: z.literal("name-profile"),
    id: profileId,
    name: z.string().max(PROFILE_NAME_MAX),
  }),
  /** Takes the extension out of that profile, and the profile off the list. */
  z.object({ kind: z.literal("remove-profile"), id: profileId }),
  z.object({ kind: z.literal("use-on"), projects: useOnSchema }),
  z.object({ kind: z.literal("tabs"), tabs: z.enum(OWN_CHROME_TABS) }),
  z.object({ kind: z.literal("ask-first"), site: z.string().min(1).max(2_048), ask: z.boolean() }),
]);
export type OwnChromeChange = z.infer<typeof ownChromeChangeSchema>;

/** Whose box a press is in: a computer that runs work, or the computer a task runs on; the home's own with neither. */
export const ownChromeWhereSchema = z.object({
  deviceId: z.string().min(1).max(64).optional(),
  taskId: z.string().min(1).max(64).optional(),
});
export type OwnChromeWhere = z.infer<typeof ownChromeWhereSchema>;

/** What a change answers: the record as it now stands there, or why nothing changed. */
export const ownChromeChangedSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), view: ownChromeViewSchema }),
  z.object({ ok: z.literal(false), text: z.string() }),
]);
export type OwnChromeChanged = z.infer<typeof ownChromeChangedSchema>;

/** One computer's box: the home's own with no `deviceId`. */
export const ownChromeComputerSchema = z.object({
  deviceId: z.string().optional(),
  name: z.string().optional(),
  view: ownChromeViewSchema.optional(),
  /** It did not answer, or its Infinitary is from before this setting. */
  unread: z.enum(["unreachable", "older"]).optional(),
});
export type OwnChromeComputer = z.infer<typeof ownChromeComputerSchema>;
export const ownChromeComputersSchema = z.object({ computers: z.array(ownChromeComputerSchema) });
export type OwnChromeComputers = z.infer<typeof ownChromeComputersSchema>;

/** A site as the ask-first list keeps it: a public name, which covers every name under it. */
export function askFirstSite(
  input: string,
): { ok: true; site: string } | { ok: false; text: string } {
  const read = normalizePrivateSite(input.trim().replace(/^(?![a-z]+:\/\/)([^/]+)\/.*$/i, "$1"));
  const site = read.ok ? read.site.replace(/^\./, "") : "";
  return site.includes(".")
    ? { ok: true, site }
    : { ok: false, text: m.settingsOwnChromeSiteRefused({ site: input.trim() }) };
}

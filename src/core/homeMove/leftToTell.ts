import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { formatList, formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { type Said, said, saidPartSchema } from "@shared/i18n/said";
import { recordUnreadSchema } from "@shared/recordUnread";
import { unreadNames } from "@shared/standbyUnread";
import { z } from "zod";
import { writePrivate } from "../devices/identity";

/**
 * What stayed behind: each task by name, with why and which computer has it,
 * the projects that start empty here, and the files the copy lacked since the
 * old home could not read them.
 */
export const workLeftSchema = z.object({
  tasks: z.array(
    z.object({ task: z.string(), computer: z.string(), why: z.array(saidPartSchema).min(1) }),
  ),
  projects: z.array(z.string()),
  unread: recordUnreadSchema.optional(),
});
export type WorkLeft = z.infer<typeof workLeftSchema>;

/**
 * What a takeover could not bring and Activity has not said yet
 * (docs/devices.md, "What the takeover brings back"): the arrive writes it in
 * the data folder before the new first mate may start, whose first start says
 * it once. The window that asked for the takeover starts over with it, so it
 * never reads the takeover's answer.
 */
export const LEFT_TO_TELL_FILE = "take-over-left.json";

/** Up to `shown` of these, then how many more. */
export const firstOf = (items: readonly string[], shown: number): string =>
  formatList([
    ...items.slice(0, shown),
    ...(items.length > shown
      ? [m.settingsTakeOverMore({ count: formatNumber(items.length - shown) })]
      : []),
  ]);

/** The projects that start empty and how to get them, then the files that did not arrive, as the answer and Activity both say them. */
export function notArrived(left: WorkLeft, filesShown = 3): Said[] {
  return [
    ...(left.projects.length
      ? [said("settingsTakeOverNotCloned", { projects: firstOf(left.projects, 3) })]
      : []),
    ...(left.unread
      ? [said("settingsTakeOverUnread", { files: unreadNames(left.unread, filesShown) })]
      : []),
  ];
}

export function keepLeftToTell(homeData: string, left: WorkLeft): void {
  if (notArrived(left).length)
    writePrivate(join(homeData, LEFT_TO_TELL_FILE), `${JSON.stringify(left)}\n`);
}

/** The takeover was undone, or Activity said it. */
export async function forgetLeft(homeData: string): Promise<void> {
  await rm(join(homeData, LEFT_TO_TELL_FILE), { force: true });
}

/** Activity's lines for the takeover that made this home; none with nothing to say. A started task left behind says so itself. */
export async function leftToTell(homeData: string): Promise<Said[]> {
  try {
    const kept = await readFile(join(homeData, LEFT_TO_TELL_FILE), "utf8");
    return notArrived(workLeftSchema.parse(JSON.parse(kept)));
  } catch {
    return [];
  }
}

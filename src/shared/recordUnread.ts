import { z } from "zod";

/** A file's place in the record, relative to the data folder, written with `/`. */
export const recordPathSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (path) =>
      !path.startsWith("/") &&
      !path.includes("\\") &&
      !path.includes("\0") &&
      path.split("/").every((part) => part !== "" && part !== "." && part !== ".."),
    // i18n-exempt: a check of the order, never shown
    { message: "a path inside the record" },
  );

/** How many of the files a copy of the record lacks are named at most; `count` says how many there are. */
export const RECORD_UNREAD_NAMED = 20;

/**
 * The places of the record a copy lacks as they are now, since the home could
 * not read them (docs/devices.md, "A file the home cannot read"): how many,
 * and the first of them by name. The copy keeps the version it had of each.
 */
export const recordUnreadSchema = z.object({
  count: z.number().int().positive(),
  paths: z.array(recordPathSchema).min(1).max(RECORD_UNREAD_NAMED),
});
export type RecordUnread = z.infer<typeof recordUnreadSchema>;

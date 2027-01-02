import { z } from "zod";
import { formatDateTime, formatList, formatTime } from "./i18n/format.ts";
import * as m from "./i18n/messages.generated.ts";

/**
 * The pictures and files attached to a card's reply field and not yet sent,
 * told to every other screen that shows the card (docs/card-authoring.md,
 * "Files that wait elsewhere"). Only counts travel: never a name or a byte,
 * and nothing is copied before the captain sends (docs/composer.md).
 */

/** The contract change that adds them (`src/shared/contract-changes/files-waiting-elsewhere.md`). */
export const FILES_WAITING = "files-waiting-elsewhere";

const countSchema = z.number().int().nonnegative().max(10_000);
/** The id a page gave itself as it loaded: another load of the same window is another page. */
const pageSchema = z.string().min(1).max(64);

/** One page of a device, and what waits in the fields of the cards it shows. */
export const waitingPageSchema = z.strictObject({
  page: pageSchema,
  cards: z
    .array(
      z.strictObject({
        card: z.string().min(1).max(256),
        pictures: countSchema,
        /** Its files, long pastes among them. */
        files: countSchema,
      }),
    )
    .max(1_000),
});
export type WaitingPage = z.infer<typeof waitingPageSchema>;

/** Everything that waits on one connection: a computer's program says all its windows', a browser tab its own. */
export const waitingPagesSchema = z.array(waitingPageSchema).max(32);

/** What waits for one card on one page, as every window reads it in the card's draft. */
export const waitingElsewhereSchema = z.strictObject({
  page: pageSchema,
  /** The paired device or browser that holds it, null for the first mate's own computer. */
  device: z.string().min(1).max(256).nullable(),
  name: z.string().min(1).max(256),
  pictures: countSchema,
  files: countSchema,
  /** When the device was last in reach, in ms; absent while it is in reach now. */
  heardAt: z.number().int().nonnegative().optional(),
});
export type WaitingElsewhere = z.infer<typeof waitingElsewhereSchema>;

/** Who reads the lines: its own page, and its device as `WaitingElsewhere.device` names it. */
export type WaitingReader = { page: string; device: string | null };

function whenWords(at: number, now: number): string {
  if (new Date(at).toDateString() === new Date(now).toDateString())
    return formatTime(at, { hour: "numeric", minute: "2-digit" });
  return formatDateTime(at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** One device's line, as `WaitingElsewhere.device` names it: its words, and whether files alone wait there. */
export type WaitingLine = { device: string | null; words: string; filesOnly: boolean };

/**
 * The lines a card's field shows above it, one per device where something
 * waits that this page does not hold, the last ending with what an answer
 * from here leaves behind; none when nothing waits elsewhere. The things are
 * counted as the footer counts what a choice carries (`carriedWithChoiceWords`).
 */
export function waitingElsewhereLines(
  waiting: readonly WaitingElsewhere[],
  reader: WaitingReader,
  now: number,
): WaitingLine[] {
  const byDevice = new Map<string | null, WaitingElsewhere>();
  for (const one of waiting) {
    if (one.page === reader.page) continue;
    const held = byDevice.get(one.device);
    byDevice.set(
      one.device,
      held
        ? { ...held, pictures: held.pictures + one.pictures, files: held.files + one.files }
        : one,
    );
  }
  let all = 0;
  const lines: WaitingLine[] = [...byDevice.values()].flatMap((one) => {
    const count = one.pictures + one.files;
    if (count === 0) return [];
    all += count;
    const items = formatList([
      ...(one.pictures > 0 ? [m.cardCarriedPictures({ count: one.pictures })] : []),
      ...(one.files > 0 ? [m.cardFilesAll({ count: one.files })] : []),
    ]);
    const said = { count, items, device: one.name };
    const words =
      one.device === reader.device
        ? m.cardFilesWaitHere({ count, items })
        : one.heardAt === undefined
          ? m.cardFilesWaitOn(said)
          : m.cardFilesWaitedOn({ ...said, when: whenWords(one.heardAt, now) });
    return [{ device: one.device, words, filesOnly: one.pictures === 0 }];
  });
  const last = lines.pop();
  if (last === undefined) return [];
  const without = m.cardFilesWaitWithout({ count: all });
  return [...lines, { ...last, words: m.cardFilesWaitLast({ line: last.words, without }) }];
}

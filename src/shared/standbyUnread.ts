import { formatList, formatNumber } from "./i18n/format";
import * as m from "./i18n/messages.generated";
import type { RecordUnread } from "./recordUnread";

/** A longer path keeps its end, where the file's own name is. */
const NAME_LENGTH = 80;

/**
 * The files of the record the home could not read, as every surface names
 * them (docs/devices.md, "A file the home cannot read"): the first few, and
 * how many more there are.
 */
export function unreadNames({ count, paths }: RecordUnread, shown = 3): string {
  const named = paths.slice(0, shown);
  const more = count - named.length;
  return formatList([
    ...named.map((path) => {
      const letters = [...path];
      return letters.length > NAME_LENGTH
        ? `\u2026${letters.slice(1 - NAME_LENGTH).join("")}`
        : path;
    }),
    ...(more > 0 ? [m.settingsTakeOverMore({ count: formatNumber(more) })] : []),
  ]);
}

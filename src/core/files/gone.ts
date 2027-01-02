import { lstatSync } from "node:fs";

/**
 * Whether an error says there is no such file: nothing by that name, or a
 * name on the way to it that is no folder. A refused, busy or failed read is
 * neither, so it says nothing of whether the file is there.
 */
export function saysGone(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * Whether the file a read just failed on is really gone, asked of the disk
 * once more: the read's own error may speak of another file, such as a copy
 * it was making, or carry a code of its own, as SQLite's do.
 */
export function isGone(abs: string): boolean {
  try {
    lstatSync(abs);
    return false;
  } catch (error) {
    return saysGone(error);
  }
}

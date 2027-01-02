import type { Stats } from "node:fs";
import { lstat, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Removes the private folders this app left in the temporary folder: those
 * whose name starts with `prefix` and that `left` says no run uses. Every
 * user of a computer can share that folder, so another user's is never
 * touched, nor one behind a link.
 */
export async function removeLeftFolders(
  prefix: string,
  left: (name: string, found: Stats) => boolean,
): Promise<void> {
  const user = process.getuid?.();
  const names = await readdir(tmpdir()).catch(() => []);
  await Promise.all(
    names.map(async (name) => {
      if (!name.startsWith(prefix)) return;
      const folder = join(tmpdir(), name);
      const found = await lstat(folder).catch(() => undefined);
      if (!found?.isDirectory() || (user !== undefined && found.uid !== user)) return;
      if (left(name, found)) await removeFolder(folder);
    }),
  );
}

/** A folder that cannot be removed now is left for a later start. */
export async function removeFolder(folder: string): Promise<void> {
  await rm(folder, { recursive: true, force: true }).catch(() => {});
}

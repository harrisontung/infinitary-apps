import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * The settings that reach the end a push into a folder starts, whatever names
 * that folder: git drops every `-c` setting on the way there but keeps the
 * variable that names the system's settings file, and a host's own git hears
 * neither. So a push that cannot name its receiving end (`folderRemotes.ts`)
 * runs with this file in the system's place: it holds the system's own
 * settings, and `receive.autogc` off. Git reads the variable from 2.32 on,
 * and a folder or a person whose own settings turn `receive.autogc` on stands
 * above it.
 */
let file: string | undefined;

/** Names the file in the app's own data, once, before anything pushes; unset, a push has only what names its receiving end. */
export function configureReceiverSettings(path: string | undefined): void {
  file = path;
}

/** The file's path, once it holds the system's settings too, or undefined where it cannot be had; `system` finds that file, asked from a folder that is there. */
export async function receiverSettings(
  system: (from: string) => Promise<string | undefined>,
): Promise<string | undefined> {
  const to = file;
  if (!to) return undefined;
  try {
    const folder = dirname(to);
    await mkdir(folder, { recursive: true });
    const own = await system(folder);
    // i18n-exempt: a git settings file
    const text = [
      "# Written by Infinitary: what its crew's pushes into a folder are received with.",
      ...(own ? ["[include]", `\tpath = "${own.replace(/["\\]/g, "\\$&")}"`] : []),
      "[receive]",
      "\tautogc = false",
      "",
    ].join("\n");
    if ((await readFile(to, "utf8").catch(() => "")) === text) return to;
    const draft = `${to}.${randomUUID().slice(0, 8)}`;
    await writeFile(draft, text, { mode: 0o600 });
    await rename(draft, to).finally(() => rm(draft, { force: true }));
    return to;
  } catch (caught) {
    console.warn(`[workspace] no settings for the end a push into a folder starts: ${caught}`);
    return undefined;
  }
}

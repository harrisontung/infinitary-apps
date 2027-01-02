import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Options, Settings } from "@anthropic-ai/claude-agent-sdk";
import { processAlive } from "../helper/lock";
import { removeFolder, removeLeftFolders } from "../storage/leftFolders";

/** Each file's own folder in the temporary folder: this, the app's process number, a random name. */
const FOLDER = "infinitary-claude-settings-";

/** The flag settings of one client start, as its query takes them. */
export type HandedSettings = {
  settings: string | Settings;
  /** Every start calls it, once its client has ended or if none starts. */
  remove: () => Promise<void>;
};

/**
 * How a client start takes its flag settings. Settings that name environment
 * variables, which only a client whose own configuration file would replace
 * them has (`carriedAccess`), go in a file of mode 0600 named by its path;
 * others go as they are.
 *
 * The clients measured (2.1.234 and 2.1.358) read the file once, at their
 * start. It stays for their whole run so that a client which reads it again
 * finds it.
 */
export async function handedSettings(settings: Options["settings"] = {}): Promise<HandedSettings> {
  if (typeof settings === "string" || !settings.env) return { settings, remove: async () => {} };
  await removeStopped();
  const folder = await mkdtemp(join(tmpdir(), `${FOLDER}${process.pid}-`));
  const file = join(folder, "settings.json");
  try {
    await writeFile(file, JSON.stringify(settings), { mode: 0o600 });
  } catch (caught) {
    await removeFolder(folder);
    throw caught;
  }
  return { settings: file, remove: () => removeFolder(folder) };
}

/** Removes what an app that stopped before its clients ended left behind. */
function removeStopped(): Promise<void> {
  return removeLeftFolders(FOLDER, (name) => {
    const pid = Number.parseInt(name.slice(FOLDER.length), 10);
    return pid > 0 && !processAlive(pid);
  });
}

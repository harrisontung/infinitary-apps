import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";

/** Where an app profile keeps what it knows of its environments, in its data folder. */
export const ENVIRONMENTS_DIR = "environments";

/** What the app keeps of a task's environment, in that task's own folder (`TaskEnvironments`). */
export const KEPT_FILE = "environment.json";

/** The folder the app's `worker-environments` scripts ship in: beside the archive in a packaged app, the checkout otherwise. */
export const shippedIn = (app: { packaged: boolean; appDir: string; resourcesDir: string }) =>
  app.packaged ? app.resourcesDir : app.appDir;

/** The names of the folders in `dir`, none where it does not exist. One that cannot be listed is an error, since it may hold some. */
export async function foldersIn(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((one) => one.isDirectory()).map(({ name }) => name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** The mark on each environment the app profile at `dataDir` makes, which stays that path's wherever its files go. */
export const containerOwner = (dataDir: string) =>
  `infinitary-${createHash("sha256").update(dataDir).digest("hex").slice(0, 12)}`;

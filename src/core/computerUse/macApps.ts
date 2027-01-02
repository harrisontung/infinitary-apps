import { execFile } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { hostEnv } from "../hostEnv";
import { REMOVED_PROGRAM, runningFile } from "../runningFile";

/**
 * The apps on this Mac and the programs running them, read by Infinitary
 * itself: which app a window belongs to is never the tool's word alone.
 */
export type MacApp = { bundleId: string; name: string; path: string; pids: number[] };
export type MacProgram = { pid: number; parent: number; path: string };

const exec = promisify(execFile);
const READ_MS = 5_000;

const FOLDERS = [
  "/Applications",
  "/Applications/Utilities",
  "/System/Applications",
  "/System/Applications/Utilities",
  "/System/Cryptexes/App/System/Applications",
  // i18n-exempt: a folder's name
  join(homedir(), "Applications"),
];
/** An app a person uses that sits in no folder of apps. */
const ELSEWHERE = ["/System/Library/CoreServices/Finder.app"];

/** Every running program with its parent and the file it runs; throws when the system does not say. */
export async function readPrograms(): Promise<MacProgram[]> {
  const { stdout } = await exec("/bin/ps", ["-axo", "pid=,ppid="], {
    env: hostEnv({ LC_ALL: "C" }),
    timeout: READ_MS,
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.split("\n").flatMap((line) => {
    const [pid, parent] = line.trim().split(/\s+/).map(Number);
    if (!pid || parent === undefined) return [];
    const file = runningFile(pid);
    return [{ pid, parent, path: file === null || file === REMOVED_PROGRAM ? "" : file }];
  });
}

/** The app whose own program this is; a helper inside an app is not the app. */
export function appOfProgram(path: string): string | undefined {
  const at = path.indexOf(".app/Contents/MacOS/");
  if (at < 0) return undefined;
  const app = path.slice(0, at + ".app".length);
  // Apps macOS keeps in a sealed image run under the image's own path.
  return app.replace("/System/Volumes/Preboot/Cryptexes/App/", "/System/Cryptexes/App/");
}

/** Whether an app is a part of another one, such as its updater. */
export function isInsideApp(path: string): boolean {
  return path.slice(0, -".app".length).includes(".app/");
}

/** The apps in a folder, and in the folders right inside it, where some makers keep theirs. */
export async function appsIn(folder: string, inside = true): Promise<string[]> {
  const names = await readdir(folder).catch(() => [] as string[]);
  const found = await Promise.all(
    names.map((name) => {
      const path = join(folder, name);
      if (name.endsWith(".app")) return [path];
      return inside ? appsIn(path, false) : [];
    }),
  );
  return found.flat();
}

const identities = new Map<string, { changed: number; id?: { bundleId: string; name: string } }>();

async function identityOf(app: string): Promise<{ bundleId: string; name: string } | undefined> {
  const file = join(app, "Contents", "Info.plist");
  const changed = await stat(file).then(
    (found) => found.mtimeMs,
    () => undefined,
  );
  if (changed === undefined) return undefined;
  const kept = identities.get(app);
  if (kept?.changed === changed) return kept.id;
  const id = await exec(
    "/usr/bin/plutil",
    ["-extract", "CFBundleIdentifier", "raw", "-o", "-", file],
    {
      env: hostEnv({ LC_ALL: "C" }),
      timeout: READ_MS,
    },
  ).then(
    ({ stdout }) => {
      const bundleId = stdout.trim();
      return bundleId ? { bundleId, name: basename(app, ".app") } : undefined;
    },
    () => undefined,
  );
  identities.set(app, { changed, ...(id ? { id } : {}) });
  return id;
}

/** Every app in the folders of apps, and every other one that runs, with the programs running each. */
export async function readMacApps(): Promise<MacApp[]> {
  const [programs, ...listed] = await Promise.all([
    readPrograms(),
    ...FOLDERS.map((folder) => appsIn(folder)),
  ]);
  const running = new Map<string, number[]>();
  for (const { pid, path } of programs) {
    const app = appOfProgram(path);
    if (app) running.set(app, [...(running.get(app) ?? []), pid]);
  }
  const paths = [...new Set([...listed.flat(), ...ELSEWHERE, ...running.keys()])];
  const apps = await Promise.all(
    paths.map(async (path): Promise<MacApp | undefined> => {
      const id = await identityOf(path);
      return id && { ...id, path, pids: running.get(path) ?? [] };
    }),
  );
  return apps.filter((app) => app !== undefined);
}

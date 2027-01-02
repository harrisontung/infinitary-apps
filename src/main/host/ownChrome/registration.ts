import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { EXTENSION_ID, RELAY_NAME } from "@shared/ownChrome/wire";

/**
 * How Chrome finds the relay (docs/task-browser.md, "The person's own
 * Chrome"): a manifest naming a launcher, kept for this person alone, so
 * neither needs an administrator. Chrome reads the manifest in its own
 * folder on macOS and Linux, and on Windows where a key of this person's
 * registry says. The launcher looks for a file that is there only while the
 * app listens, so a try with the app closed starts no program of the app's.
 */

export type RelayRegistration = {
  platform: NodeJS.Platform;
  /** The app's own folder for the launcher, and on Windows the manifest. */
  folder: string;
  /** Chrome's own folder for manifests; unused on Windows. */
  manifests: string;
  /** What starts the relay: the app, and its words. */
  program: string;
  words: readonly string[];
  /** On Windows, points this person's registry at the manifest, or takes the key away. */
  setKey?: (manifest: string | undefined) => Promise<void>;
};

const LISTENING = "listening";

const inShell = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`;
/** A batch file reads `%` anywhere, in quotes too. */
const inBatch = (word: string): string => `"${word.replaceAll("%", "%%")}"`;

export function launcherText(registration: RelayRegistration): string {
  const { platform, folder, program, words } = registration;
  const mark = join(folder, LISTENING);
  // i18n-exempt: a launcher's commands, never shown
  return platform === "win32"
    ? [
        "@echo off",
        "chcp 65001 >nul",
        `if not exist ${inBatch(mark)} exit /b 0`,
        [program, ...words].map(inBatch).join(" "),
        "",
      ].join("\r\n")
    : [
        "#!/bin/sh",
        `[ -e ${inShell(mark)} ] || exit 0`,
        `exec ${[program, ...words].map(inShell).join(" ")}`,
        "",
      ].join("\n");
}

const launcherOf = ({ platform, folder }: RelayRegistration): string =>
  join(folder, platform === "win32" ? "relay.bat" : "relay.sh");

const manifestOf = ({ platform, folder, manifests }: RelayRegistration): string =>
  join(platform === "win32" ? folder : manifests, `${RELAY_NAME}.json`);

export async function register(registration: RelayRegistration): Promise<void> {
  const launcher = launcherOf(registration);
  const manifest = manifestOf(registration);
  await mkdir(registration.folder, { recursive: true, mode: 0o700 });
  await writeFile(launcher, launcherText(registration));
  await chmod(launcher, 0o700);
  if (registration.platform !== "win32") await mkdir(registration.manifests, { recursive: true });
  await writeFile(
    manifest,
    `${JSON.stringify(
      {
        name: RELAY_NAME,
        description: "Infinitary",
        path: launcher,
        type: "stdio",
        allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
      },
      null,
      2,
    )}\n`,
  );
  await registration.setKey?.(manifest);
}

export async function unregister(registration: RelayRegistration): Promise<void> {
  await registration.setKey?.(undefined);
  await rm(manifestOf(registration), { force: true });
  await rm(launcherOf(registration), { force: true });
  await listening(registration, false);
}

/** Tells the launcher whether the app listens. */
export async function listening({ folder }: RelayRegistration, on: boolean): Promise<void> {
  const mark = join(folder, LISTENING);
  if (on) await writeFile(mark, "");
  else await rm(mark, { force: true });
}

import { execFile } from "node:child_process";
import { access, readlink } from "node:fs/promises";
import { posix, win32 } from "node:path";
import { promisify } from "node:util";
import { processAlive } from "@core/helper/lock";
import { RELAY_NAME } from "@shared/ownChrome/wire";
import type { RelayRegistration } from "./registration";

/**
 * Where the person's own Chrome keeps what this app needs of it
 * (docs/task-browser.md, "The person's own Chrome"): the folder or registry
 * key it finds the relay by, and the mark it leaves while it runs. Google
 * Chrome in its standard folder alone; nothing of a profile is read.
 */
export type PersonsChrome = Pick<RelayRegistration, "manifests" | "setKey"> & {
  runs: () => Promise<boolean>;
};

const WINDOWS_KEY = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${RELAY_NAME}`;

/** Chrome's lock on macOS and Linux is a link to `<computer>-<process>`, left behind by a crash. */
async function lockHeld(lock: string): Promise<boolean> {
  try {
    const pid = Number((await readlink(lock)).split("-").at(-1));
    return Number.isInteger(pid) && pid > 0 && processAlive(pid);
  } catch {
    return false;
  }
}

export function personsChrome({
  platform,
  home,
  env,
}: {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
}): PersonsChrome {
  if (platform === "win32") {
    // i18n-exempt: folder names Windows and Chrome gave, never shown
    const data = win32.join(
      env.LOCALAPPDATA || win32.join(home, "AppData", "Local"),
      "Google/Chrome/User Data",
    );
    return {
      manifests: "",
      setKey: async (manifest) => {
        const change = manifest
          ? ["add", WINDOWS_KEY, "/ve", "/t", "REG_SZ", "/d", manifest, "/f"]
          : ["delete", WINDOWS_KEY, "/f"];
        const done = promisify(execFile)(
          win32.join(env.SystemRoot || "C:\\Windows", "System32", "reg.exe"),
          change,
          {
            env,
            windowsHide: true,
          },
        );
        // A key that was never there is as good as one taken away.
        await (manifest ? done : done.catch(() => undefined));
      },
      // Windows removes this file as the process holding it ends, however it ends.
      runs: () =>
        access(win32.join(data, "lockfile")).then(
          () => true,
          () => false,
        ),
    };
  }
  // i18n-exempt: folder names macOS and Chrome gave, never shown
  const data =
    platform === "darwin"
      ? posix.join(home, "Library/Application Support/Google/Chrome")
      : posix.join(
          env.CHROME_CONFIG_HOME || env.XDG_CONFIG_HOME || posix.join(home, ".config"),
          "google-chrome",
        );
  return {
    manifests: posix.join(data, "NativeMessagingHosts"),
    runs: () => lockHeld(posix.join(data, "SingletonLock")),
  };
}

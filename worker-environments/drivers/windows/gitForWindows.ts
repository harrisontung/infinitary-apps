import { existsSync } from "node:fs";
import { win32 } from "node:path";

/** The field of the failure of a computer without Git for Windows, or one installed without its own OpenSSH. */
export const NEEDS_GIT = "git";

/**
 * Git for Windows' ssh, by the search path that leads to its git, where the
 * program that makes its keys is beside it. Never Windows' own: when input
 * arrives just as a command ends, that one can wait for good for a read that
 * nothing will end (OpenSSH_for_Windows 9.5, `syncio_close`).
 */
export function gitSsh(
  env: Readonly<Record<string, string | undefined>>,
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  // A copy of Windows' environment keeps its names' own case, and there it is Path.
  const path = Object.entries(env).find(([name]) => name.toUpperCase() === "PATH")?.[1] ?? "";
  return path
    .split(win32.delimiter)
    .filter((folder) => win32.isAbsolute(folder) && exists(win32.join(folder, "git.exe")))
    .flatMap((folder) => ["..", "..\\.."].map((up) => win32.join(folder, up, "usr\\bin\\ssh.exe")))
    .find((ssh) => exists(ssh) && exists(keygenBeside(ssh)));
}

export const keygenBeside = (ssh: string) => win32.join(win32.dirname(ssh), "ssh-keygen.exe");

/** A path as Git's own programs and shell read it: on their command line they take two backslashes for one. */
export const gitPath = (path: string) => path.replaceAll("\\", "/");

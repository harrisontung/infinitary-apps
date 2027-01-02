import { resolve } from "node:path";
import type { TaskShell } from "../session/session";

/**
 * Pushes into a repository that is a folder of this computer. Git then runs
 * the receiving end here too, by the settings of that repository and not
 * those of the command that pushes, and that end starts git's own cleanup,
 * which can delete the only copy of an object (`gitPacking.ts`). So the
 * receiving end is named with that cleanup off (`receive.autogc`, which
 * stands above `maintenance.auto` there on every git).
 */
// i18n-exempt: a command git runs, never shown to a person
const RECEIVES = "git -c receive.autogc=false receive-pack";

/**
 * The folder an address names, or undefined for one git reaches another way,
 * by git's own test (`url_is_local_not_ssh` in its `connect.c`): anything
 * with a colon before its first slash is a host's, but a Windows drive.
 * `from` is where git runs.
 */
export function folderAt(address: string, from: string): string | undefined {
  const file = /^file:\/\/(.*)$/is.exec(address)?.[1];
  if (file !== undefined) {
    try {
      // `file:///C:/work` names a drive, and no folder below the root.
      return resolve(decodeURIComponent(file).replace(/^\/(?=[a-z]:)/i, ""));
    } catch {
      return resolve(file);
    }
  }
  if (!/^[a-z]:[\\/]/i.test(address) && /^[^/]*:/.test(address)) return undefined;
  return address ? resolve(from, address) : undefined;
}

/** Each remote's push addresses, as `git remote -v` prints them, its `insteadOf` rules applied. */
export function pushAddresses(said: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const line of said.split("\n")) {
    const [, name, address] = /^([^\t]+)\t(.*) \(push\)$/.exec(line) ?? [];
    if (name && address) found.set(name, [...(found.get(name) ?? []), address]);
  }
  return found;
}

/** The folders among the addresses a remote pushes to. */
export function foldersAmong(addresses: readonly string[], from: string): string[] {
  return addresses.flatMap((address) => folderAt(address, from) ?? []);
}

/**
 * The folders a remote pushes into; none where one of its addresses is a
 * host's, whose own git may refuse `RECEIVES`. Its folders are then received
 * with `receiverSettings.ts` alone.
 */
export function foldersOf(addresses: readonly string[], from: string): string[] {
  const folders = foldersAmong(addresses, from);
  return folders.length === addresses.length ? folders : [];
}

/** Options of `git push` that take the next argument as their value. */
export const PUSH_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  "-o",
  "--push-option",
  "--repo",
  "--receive-pack",
  "--exec",
]);

/** The remote or address that the arguments after `push` name, if they name one. */
export function pushedTo(words: readonly string[]): string | undefined {
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at] as string;
    if (word === "--") return words[at + 1];
    if (PUSH_VALUE_OPTIONS.has(word)) at += 1;
    else if (!word.startsWith("-")) return word;
  }
  return undefined;
}

/** The argument that has a push into a folder start no cleanup there. */
export const RECEIVE_PACK = `--receive-pack=${RECEIVES}`;

/**
 * A task's shell whose git pushes into each of `remotes` that is a folder
 * without starting git's own cleanup there, as the app's own pushes do. Its
 * settings go beside those every child has (`gitRouteEnv`), after any the
 * app itself was started with.
 */
export function withFolderRemotes(
  shell: TaskShell | undefined,
  remotes: ReadonlyMap<string, readonly string[]>,
  from: string,
): TaskShell | undefined {
  const names = [...remotes].flatMap(([name, addresses]) =>
    foldersOf(addresses, from).length > 0 ? [name] : [],
  );
  if (names.length === 0) return shell;
  const inherited = Number(process.env.GIT_CONFIG_COUNT) || 0;
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(inherited + names.length) };
  for (const [nth, name] of names.entries()) {
    env[`GIT_CONFIG_KEY_${inherited + nth}`] = `remote.${name}.receivepack`;
    env[`GIT_CONFIG_VALUE_${inherited + nth}`] = RECEIVES;
  }
  return { ...shell, env: { ...shell?.env, ...env }, path: shell?.path ?? [] };
}

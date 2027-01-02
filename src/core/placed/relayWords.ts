import { readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";

/** One file for each relay, `relay-<its process number>` (tailscale-helper/pace/presence.go). */
const RELAY_FILE = /^relay-([1-9]\d{0,9})$/;
/** A relay writes its word every second; an older one tells nothing of now. */
const WORD_KEPT_MS = 6_000;
/** A relay that was killed leaves its file, which no relay touches again. */
const FILE_KEPT_MS = 60_000;

/** What a paced download's relay says: the bytes it brought, and how late answers came. */
export type RelayWord = { pid: number; received: number; lateMs?: number };

/** A whole word of `<when> <bytes received> <milliseconds late, or ->`; anything else tells nothing. */
export function relayWord(text: string, now: number): Omit<RelayWord, "pid"> | undefined {
  const [, when, bytes, late] = /^(\d{1,15}) (\d{1,15}) (\d{1,9}|-)\n$/.exec(text) ?? [];
  const age = now - Number(when);
  if (!when || !(age >= 0 && age <= WORD_KEPT_MS)) return undefined;
  return { received: Number(bytes), ...(late === "-" ? {} : { lateMs: Number(late) }) };
}

/** The relays that carry a download on this computer now. */
export async function readRelays(folder: string): Promise<RelayWord[]> {
  const names = await readdir(folder).catch(() => []);
  const words = await Promise.all(
    names.map(async (name) => {
      const pid = Number(RELAY_FILE.exec(name)?.[1]);
      if (!pid) return undefined;
      const path = join(folder, name);
      const text = await readFile(path, "utf8").catch(() => "");
      // After the file: a relay may write its word while this reads the folder.
      const now = Date.now();
      const word = relayWord(text, now);
      if (word) return { pid, ...word };
      const written = await stat(path).then(
        (file) => file.mtimeMs,
        () => now,
      );
      if (now - written > FILE_KEPT_MS) await rm(path, { force: true }).catch(() => {});
      return undefined;
    }),
  );
  return words.filter((word) => word !== undefined);
}

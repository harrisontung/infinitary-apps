import { constants } from "node:os";
import koffi from "koffi";

/**
 * Which file a running program of this Mac executes, as macOS says it. The
 * name `ps` prints is the one the program was started with, which its starter
 * chooses: a relative one, or another app's.
 */

/** What `runningFile` gives for a program whose own file is deleted: no installed file reads as it. */
export const REMOVED_PROGRAM = "removed";

/** `PROC_PIDPATHINFO_MAXSIZE` (sys/proc_info.h). */
const PATH_BYTES = 4096;

type Read = (pid: number, buffer: Buffer, size: number) => number;
let read: Read | undefined;

/** Where the file a program runs is now, followed through a move; `REMOVED_PROGRAM` once deleted, null unread. */
export function runningFile(pid: number): string | null {
  // i18n-exempt: a native function signature, never shown to a person.
  const signature = "int proc_pidpath(int pid, _Out_ void *buffer, uint32_t size)";
  try {
    read ??= koffi.load("/usr/lib/libSystem.B.dylib").func(signature) as Read;
    const buffer = Buffer.alloc(PATH_BYTES);
    const length = read(pid, buffer, PATH_BYTES);
    if (length > 0) return buffer.toString("utf8", 0, length);
    return koffi.errno() === constants.errno.ENOENT ? REMOVED_PROGRAM : null;
  } catch (error) {
    console.warn(`[app] could not read which file runs: ${(error as Error).message}`);
    return null;
  }
}

import { readdir, readFile, readlink, stat } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import { hostPlatform } from "../platform";
import { readLsof } from "./openFiles";
import type { ProcessReading } from "./processResources";

export type DiskFile = {
  pid: number;
  program: string;
  path: string;
  device: bigint;
  inode: bigint;
  sizeBytes: number;
  allocatedBytes?: number;
  read: boolean;
  write: boolean;
};

function lsofFiles(text: string): DiskFile[] {
  const files: DiskFile[] = [];
  let pid = 0;
  let program = "";
  let fields = new Map<string, string>();
  const keep = () => {
    const path = fields.get("n");
    const device = fields.get("D");
    const inode = fields.get("i");
    const size = fields.get("s");
    const access = fields.get("a");
    if (
      pid > 0 &&
      program &&
      path &&
      isAbsolute(path) &&
      fields.get("t") === "REG" &&
      device &&
      /^(0x[\da-f]+|\d+)$/i.test(device) &&
      inode &&
      /^\d+$/.test(inode) &&
      size &&
      /^\d+$/.test(size) &&
      Number.isSafeInteger(Number(size)) &&
      access &&
      /^[ruw]$/.test(access) &&
      /^\d+$/.test(fields.get("f") ?? "")
    ) {
      files.push({
        pid,
        program,
        path,
        device: BigInt(device),
        inode: BigInt(inode),
        sizeBytes: Number(size),
        read: access !== "w",
        write: access !== "r",
      });
    }
    fields = new Map();
  };
  for (const record of text.split("\0")) {
    const field = record.replace(/^\n/, "");
    const value = field.slice(1);
    if (field[0] === "p") {
      keep();
      pid = Number(value);
      program = "";
    } else if (field[0] === "c") {
      program = value;
    } else if (field[0] === "f") {
      keep();
      fields.set("f", value);
    } else if (field[0]) fields.set(field[0], value);
  }
  keep();
  return files;
}

/**
 * A process's set, or a regular file's at a numeric descriptor: the only sets `lsofFiles` reads,
 * so a busy Mac's sockets, pipes and folders never count toward the reading's bound.
 */
const REGULAR_FILE_SETS = /^(?:p|f\d+(?=\0).*\0tREG\0)/s;

async function procFiles(processes: readonly ProcessReading[]): Promise<DiskFile[]> {
  const files: DiskFile[] = [];
  const uid = process.getuid?.();
  const until = performance.now() + 3_000;
  for (const { pid, exited } of processes) {
    if (performance.now() >= until) break;
    if (exited) continue;
    const base = `/proc/${pid}`;
    // As on the Mac, do not inspect another user's open names.
    if ((await stat(base).catch(() => undefined))?.uid !== uid) continue;
    const [executable, descriptors] = await Promise.all([
      readlink(`${base}/exe`).catch(() => ""),
      readdir(`${base}/fd`).catch(() => []),
    ]);
    // comm can hold a thread name rather than the executable that owns the file.
    const program = basename(executable.replace(/ \(deleted\)$/, ""));
    if (!program) continue;
    for (const fd of descriptors) {
      if (performance.now() >= until) break;
      const handle = `${base}/fd/${fd}`;
      const meta = await stat(handle, { bigint: true }).catch(() => undefined);
      if (!meta?.isFile() || !Number.isSafeInteger(Number(meta.size))) continue;
      const [path, info] = await Promise.all([
        readlink(handle).catch(() => ""),
        readFile(`${base}/fdinfo/${fd}`, "utf8").catch(() => ""),
      ]);
      const flags = /^flags:\s+([0-7]+)$/m.exec(info)?.[1];
      if (!isAbsolute(path) || !flags) continue;
      const access = Number.parseInt(flags, 8) & 3;
      if (access === 3) continue;
      files.push({
        pid,
        program,
        path: path.replace(/ \(deleted\)$/, ""),
        device: meta.dev,
        inode: meta.ino,
        sizeBytes: Number(meta.size),
        read: access !== 1,
        write: access !== 0,
      });
    }
  }
  return files;
}

/** No file contents, command-line arguments, or environments are read. */
export async function readDiskOpenFiles(
  processes: readonly ProcessReading[],
  requireComplete = false,
): Promise<DiskFile[]> {
  switch (hostPlatform()) {
    case "darwin": {
      const uid = process.getuid?.();
      if (uid === undefined) return [];
      // `-a` lists what both `-u` and `-d` select, where lsof would otherwise list either. `^txt`
      // leaves out each file a program maps, such as every library it loads: it has no numeric
      // descriptor and is most of a busy Mac's listing.
      const text = await readLsof(["-a", "-u", String(uid), "-d", "^txt", "-F0pcftasnDi"], {
        timeoutMs: 3_000,
        maxBuffer: 16 * 1024 * 1024,
        requireComplete,
        keep: REGULAR_FILE_SETS,
      });
      return text
        ? lsofFiles(text).map((file) => ({ ...file, program: basename(file.program) }))
        : [];
    }
    case "linux":
      // A program here can refuse to list its open files, so no reading is complete.
      return requireComplete ? [] : procFiles(processes);
    default:
      return [];
  }
}

import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

/**
 * A disk with little room, under one folder's `.jsonl` files only: a write takes the bytes that
 * still fit and is then refused with the system's own answer, as a real full volume does, and
 * what is cut off or removed gives its room back. Every byte lands in a real file. `keepsHalf`
 * also refuses to give anything back until there is room, as a volume that copies on write can.
 */
export function smallDisk(folder: string) {
  const { openSync, closeSync, writeFileSync, appendFileSync, truncateSync, rmSync } = fs;
  const real = { openSync, closeSync, writeFileSync, appendFileSync, truncateSync, rmSync };
  const opened = new Map<number, string>();
  let room = Number.POSITIVE_INFINITY;
  let keepsHalf = false;
  const ours = (path: unknown): path is string =>
    typeof path === "string" && path.startsWith(folder) && path.endsWith(".jsonl");
  const refusal = (syscall: string) =>
    Object.assign(new Error(`ENOSPC: no space left on device, ${syscall}`), {
      errno: -28,
      code: "ENOSPC",
      syscall,
    });
  const take = (data: unknown, write: (bytes: Buffer) => void) => {
    const bytes = Buffer.from(data as string);
    const fits = bytes.subarray(0, Math.min(bytes.length, room));
    write(fits);
    room -= fits.length;
    if (fits.length < bytes.length) throw refusal("write");
  };
  // Not through Node's own `appendFileSync`, which calls the replaced `writeFileSync` and would take the room twice.
  const written = (to: fs.PathOrFileDescriptor, flag: string, bytes: Buffer) => {
    const fd = typeof to === "number" ? to : real.openSync(to as string, flag);
    try {
      if (bytes.length > 0) fs.writeSync(fd, bytes);
    } finally {
      if (fd !== to) real.closeSync(fd);
    }
  };
  const giveBack = (path: string, syscall: string, change: () => void) => {
    if (keepsHalf) throw refusal(syscall);
    const before = fs.statSync(path).size;
    change();
    room += before - (fs.existsSync(path) ? fs.statSync(path).size : 0);
  };
  Object.assign(fs, {
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      const fd = real.openSync(...args);
      if (ours(args[0])) opened.set(fd, args[0]);
      return fd;
    },
    closeSync: (fd: number) => {
      opened.delete(fd);
      real.closeSync(fd);
    },
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      const [to, data] = args;
      if (typeof to === "number" ? !opened.has(to) : !ours(to)) return real.writeFileSync(...args);
      take(data, (bytes) => written(to, "w", bytes));
    },
    appendFileSync: (...args: Parameters<typeof fs.appendFileSync>) => {
      const [to, data] = args;
      if (!ours(to)) return real.appendFileSync(...args);
      take(data, (bytes) => written(to, "a", bytes));
    },
    truncateSync: (path: string, size?: number) => {
      if (!ours(path)) return real.truncateSync(path, size);
      giveBack(path, "ftruncate", () => real.truncateSync(path, size));
    },
    rmSync: (...args: Parameters<typeof fs.rmSync>) => {
      const [path] = args;
      if (!ours(path)) return real.rmSync(...args);
      giveBack(path, "unlink", () => real.rmSync(...args));
    },
  });
  syncBuiltinESMExports();
  return {
    /** Leaves `bytes` free. */
    fill(bytes: number, options: { keepsHalf?: boolean } = {}) {
      room = bytes;
      keepsHalf = options.keepsHalf === true;
    },
    free() {
      room = Number.POSITIVE_INFINITY;
      keepsHalf = false;
    },
    restore() {
      Object.assign(fs, real);
      syncBuiltinESMExports();
    },
  };
}

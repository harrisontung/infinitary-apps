import { execFile } from "node:child_process";
import { lstat, mkdir, readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { hostEnv } from "../hostEnv";
import { removeAll } from "../removeWhole";
import { downloadChecked, UpdateChecksumProblem } from "../update/updateDownload";

/**
 * Infinitary's own copy of a computer use tool (docs/computer-use.md, "The
 * copy"): one pinned release, downloaded from its maker, kept only when its
 * bytes match the SHA-256 written here and its maker signed it, and deleted
 * whole. The maker's install script never runs, and a copy the person
 * installed themselves is never read, used or removed.
 */
export type ToolRelease = {
  version: string;
  url: string;
  bytes: number;
  sha256: string;
  /** The app in the archive, such as `CuaDriver.app`. */
  app: string;
  /** What its signature must satisfy, in codesign's requirement language. */
  signer: string;
};

const exec = promisify(execFile);

/** What a copy does outside this process; a test gives its own. */
export type CopyPrograms = {
  fetch: typeof fetch;
  unpack: (archive: string, into: string) => Promise<void>;
  /** Throws unless the app is whole and satisfies `signer`. */
  verify: (app: string, signer: string) => Promise<void>;
};

export const copyPrograms: CopyPrograms = {
  fetch: (...args) => fetch(...args),
  unpack: async (archive, into) => {
    await exec("/usr/bin/tar", ["-xzf", archive, "-C", into, "--no-same-owner"], {
      env: hostEnv({ LC_ALL: "C" }),
      timeout: 60_000,
    });
  },
  verify: async (app, signer) => {
    await exec("/usr/bin/codesign", ["--verify", "--deep", "--strict", `-R=${signer}`, app], {
      env: hostEnv({ LC_ALL: "C" }),
      timeout: 30_000,
    });
  },
};

export class ToolCopy {
  private installing: { done: Promise<string>; abort: AbortController } | undefined;

  constructor(
    /** Infinitary's folder for this tool; everything in it is Infinitary's to delete. */
    readonly dir: string,
    private readonly release: ToolRelease,
    private readonly programs: CopyPrograms = copyPrograms,
  ) {}

  get app(): string {
    return join(this.dir, this.release.version, this.release.app);
  }

  async present(): Promise<boolean> {
    return this.installing !== undefined || (await isFolder(this.dir));
  }

  /** The app's path once the pinned release is in place and its signature holds, asked each time. */
  install(): Promise<string> {
    if (!this.installing) {
      const abort = new AbortController();
      const done = this.place(abort.signal).finally(() => {
        this.installing = undefined;
      });
      this.installing = { done, abort };
    }
    return this.installing.done;
  }

  async remove(): Promise<void> {
    const { installing } = this;
    installing?.abort.abort();
    await installing?.done.catch(() => undefined);
    // i18n-exempt: a reason for the log; the next round tries again
    if (!removeAll(this.dir)) throw new Error(`${this.dir} could not be deleted`);
  }

  private async place(signal: AbortSignal): Promise<string> {
    const { app, release, programs } = this;
    if (await isFolder(app)) {
      const holds = await programs.verify(app, release.signer).then(
        () => true,
        () => false,
      );
      if (holds) return app;
    }
    // An older version, a download that was cut off, or a copy someone changed.
    if (!removeAll(this.dir)) throw new Error(`${this.dir} could not be deleted`);
    const fresh = join(this.dir, "fresh");
    await mkdir(fresh, { recursive: true, mode: 0o700 });
    try {
      const archive = join(this.dir, "download.tar.gz");
      await downloadChecked(programs.fetch, release, archive, {
        signal,
        maxBytes: release.bytes,
      }).catch((error: unknown) => {
        signal.throwIfAborted();
        // The download speaks of an update, in the person's language; this is read by a command.
        throw new Error(
          error instanceof UpdateChecksumProblem
            ? "the download is not the file this Infinitary was built to use, so it was deleted"
            : "the download did not arrive",
        );
      });
      await programs.unpack(archive, fresh);
      const unpacked = await this.find(fresh);
      await programs.verify(unpacked, release.signer);
      signal.throwIfAborted();
      await mkdir(join(this.dir, release.version), { recursive: true, mode: 0o700 });
      await rename(unpacked, app);
      removeAll(archive);
      removeAll(fresh);
      return app;
    } catch (error) {
      removeAll(this.dir);
      throw error;
    }
  }

  /** The app in the archive, at its top or in its one folder; a link is not it. */
  private async find(dir: string): Promise<string> {
    const folders = [dir, ...(await readdir(dir)).map((name) => join(dir, name))];
    for (const folder of folders) {
      const app = join(folder, this.release.app);
      if (await isFolder(app)) return app;
    }
    throw new Error(`The download holds no ${this.release.app}`);
  }
}

async function isFolder(path: string): Promise<boolean> {
  return lstat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );
}

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";

/**
 * The one record of computer use on this computer: which app each task
 * holds, and the action on its way to a tool, on the disk before the action
 * is sent, so a restart knows that its outcome is unknown. Only the owner
 * (`owner.ts`) reads or writes it. What is set holds in this run at once,
 * with no wait, so two tasks never both take one app.
 */
const useSchema = z.object({
  app: z.object({ bundleId: z.string(), name: z.string() }),
  /** The action sent and not answered yet, in the command's words. */
  sent: z.string().optional(),
  /** An action whose outcome nobody knows, until the task has been told. */
  unknown: z.string().optional(),
});
const recordSchema = z.object({ version: z.literal(1), uses: z.record(z.string(), useSchema) });

export type KeptUse = z.infer<typeof useSchema>;

export class ComputerUseRecord {
  private readonly uses = new Map<string, KeptUse>();
  private writing: Promise<unknown> = Promise.resolve();
  private loading: Promise<void> | undefined;

  constructor(private readonly file: string) {}

  /** What an earlier run left, read once; nothing else here is asked before it. */
  load(): Promise<void> {
    this.loading ??= this.read();
    return this.loading;
  }

  get(task: string): Readonly<KeptUse> | undefined {
    return this.uses.get(task);
  }

  entries(): [string, Readonly<KeptUse>][] {
    return [...this.uses];
  }

  /** Keeps a use; throws, with it taken back, when the disk does not hold it. */
  async set(task: string, use: KeptUse): Promise<void> {
    const before = this.uses.get(task);
    this.uses.set(task, use);
    try {
      await this.write();
    } catch (error) {
      // What is not on the disk is not so: the caller sends nothing on a failed write.
      if (this.uses.get(task) === use) {
        if (before) this.uses.set(task, before);
        else this.uses.delete(task);
      }
      throw error;
    }
  }

  /**
   * Lets a use go, or an action's mark, whatever the disk says: after a
   * failed write a restart reads the older file, which calls an answered
   * action unknown and never undoes one.
   */
  async settle(task: string, use: KeptUse | undefined): Promise<void> {
    if (use) this.uses.set(task, use);
    else if (!this.uses.delete(task)) return;
    await this.write().catch((error: unknown) => {
      console.warn(`[computer-use] the record could not be written: ${String(error)}`);
    });
  }

  /** Settles once every write asked for so far has. */
  async written(): Promise<void> {
    await this.writing;
  }

  private async read(): Promise<void> {
    const text = await readFile(this.file, "utf8").catch(() => undefined);
    if (text === undefined) return;
    let found: unknown;
    try {
      found = JSON.parse(text);
    } catch {
      return;
    }
    const parsed = recordSchema.safeParse(found);
    if (!parsed.success) return;
    for (const [task, { app, sent, unknown }] of Object.entries(parsed.data.uses)) {
      const lost = sent ?? unknown;
      this.uses.set(task, { app, ...(lost ? { unknown: lost } : {}) });
    }
  }

  /** One write at a time, each of everything as it is when its turn comes. */
  private write(): Promise<void> {
    const next = this.writing.then(async () => {
      await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
      const fresh = `${this.file}.next`;
      await writeFile(fresh, JSON.stringify({ version: 1, uses: Object.fromEntries(this.uses) }), {
        mode: 0o600,
      });
      await rename(fresh, this.file);
    });
    this.writing = next.catch(() => undefined);
    return next;
  }
}

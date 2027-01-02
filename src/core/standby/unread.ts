import { accessSync } from "node:fs";
import { access, constants } from "node:fs/promises";
import { RECORD_UNREAD_NAMED, type RecordUnread } from "@shared/recordUnread";
import { saysGone } from "../files/gone";

/**
 * Why a copy lacks a place of the record as it is now (docs/devices.md, "A
 * file the home cannot read"): a `file` the home could not read, tried again
 * by itself; a `folder` it could not list after the copy held what was in
 * it, settled by the next look that lists it; or a place still `unlisted`
 * when the copy was taken whole, which only another full copy brings.
 */
export type Unread = "file" | "folder" | "unlisted";

/** What a copy lacks as an order and a view say it: how many places, and the first by name; undefined when it lacks none. */
export function unreadOf(unread: ReadonlyMap<string, Unread> | null): RecordUnread | undefined {
  if (!unread?.size) return undefined;
  return { count: unread.size, paths: [...unread.keys()].sort().slice(0, RECORD_UNREAD_NAMED) };
}

/** What is known of one copy: where it stands, and each place it lacks; null until it took a full copy. */
type Lacking = {
  ack: number | null;
  unread: Map<string, Unread> | null;
  wake: (() => void) | null;
};

/** The places the home could not read, over every copy: what a look says of them, and when each is tried again. */
export class UnreadPlaces<Copy extends Lacking> {
  /** The places of the record the last look could not read. */
  private closed: ReadonlySet<string> = new Set();
  /** The next try of the files no one could read, and how long the one after it waits. */
  private timer: ReturnType<typeof setTimeout> | null = null;
  private waitMs: number;

  constructor(
    private readonly way: {
      copies: () => Iterable<Copy>;
      abs: (path: string) => string;
      carries: (copy: Copy, path: string) => boolean;
      /** Makes each of these the next change, read when it is sent. */
      changed: (paths: readonly string[]) => void;
      running: () => boolean;
      /** How long the first try waits, and the most any later one does. */
      firstMs: number;
      mostMs: number;
    },
  ) {
    this.waitMs = way.firstMs;
  }

  /** Forgets the last look and ends the wait, as the stream stops. */
  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.waitMs = this.way.firstMs;
    this.closed = new Set();
  }

  /** Whether a folder the watch named is a change itself: it cannot be read, or could not before. */
  folderChanged(path: string): boolean {
    if (this.closed.has(path)) return true;
    for (const copy of this.way.copies()) if (copy.unread?.has(path)) return true;
    try {
      accessSync(this.way.abs(path), constants.R_OK | constants.X_OK);
      return false;
    } catch {
      return true;
    }
  }

  /**
   * What a look could not read is a change no copy has; what it read again is
   * one too, after every change the look found there, or sends a copy taken
   * whole meanwhile another full copy, since no look knew what that one missed.
   */
  lookedOver(closed: readonly string[]): void {
    this.closed = new Set(closed);
    const changed: string[] = [];
    for (const copy of this.way.copies()) {
      if (!copy.unread) continue;
      for (const path of closed)
        if (!copy.unread.has(path) && this.way.carries(copy, path)) changed.push(path);
      for (const [path, why] of copy.unread) {
        if (why === "file" || this.closed.has(path)) continue;
        if (why === "unlisted") {
          copy.unread = null;
          copy.wake?.();
          break;
        }
        changed.push(path);
      }
    }
    this.way.changed(changed);
  }

  /**
   * Tries each file a copy lacks again, though its size and time are as they
   * were: one that opens now, or is gone, is the next change. Nothing is
   * opened here, since closing a database file would drop the locks SQLite
   * holds on it.
   */
  async tryAgain(): Promise<void> {
    const paths = new Set<string>();
    for (const copy of this.way.copies())
      if (copy.ack !== null)
        for (const [path, why] of copy.unread ?? []) if (why === "file") paths.add(path);
    const changed: string[] = [];
    for (const path of paths)
      try {
        await access(this.way.abs(path), constants.R_OK);
        changed.push(path);
      } catch (error) {
        if (saysGone(error)) changed.push(path);
      }
    if (this.way.running()) this.way.changed(changed);
  }

  /** The next try, sooner at first and then as often as a look, while any copy lacks a file. */
  tryLater(): void {
    if (this.timer || !this.way.running()) return;
    const lacking = [...this.way.copies()].some(
      (copy) => copy.ack !== null && [...(copy.unread?.values() ?? [])].includes("file"),
    );
    if (!lacking) {
      this.waitMs = this.way.firstMs;
      return;
    }
    const timer = setTimeout(() => {
      void this.tryAgain().finally(() => {
        if (this.timer !== timer) return;
        this.timer = null;
        this.tryLater();
      });
    }, this.waitMs);
    timer.unref?.();
    this.timer = timer;
    this.waitMs = Math.min(this.waitMs * 2, this.way.mostMs);
  }
}

import type { HostChildProcess, HostChildSpawner } from "../host";

/** How long a resource reading waits for one of these before it goes on without it. */
export const READ_WAIT_MS = 250;
/** A process silent this long is stuck in a read, not slow to start on a busy computer. */
export const READ_SILENT_MS = 10_000;
/** The first process that ends may be followed at once; each later one waits twice as long as the last. */
export const READ_START_GAP_MS = 60_000;

/**
 * Asks one lasting process for a reading, so a fault in the system's own calls
 * ends that process and never this one. `read` never rejects: a process that
 * ends, hangs or cannot start answers `none`.
 *
 * The next reading starts a process that ended again. macOS records each crash
 * and may show it to the person, so the starts of one that keeps ending come
 * further and further apart. A process whose answer `heard` finds nothing in
 * is ended by the same rule rather than kept for nothing.
 */
export class SystemReader<Reading> {
  private child: HostChildProcess | undefined;
  /** The one question under way; an answer that comes after its reading went on is dropped. */
  private asked: { at: number; answer: (reading: Reading) => void } | undefined;
  private startAfter = Number.NEGATIVE_INFINITY;
  private gap = READ_START_GAP_MS;
  private disposed = false;

  constructor(
    private readonly spawner: HostChildSpawner,
    private readonly none: Reading,
    private readonly heard: (answer: unknown) => Reading | undefined,
    private readonly now: () => number = () => performance.now(),
  ) {}

  read(): Promise<Reading> {
    if (this.asked && this.now() - this.asked.at >= READ_SILENT_MS) this.end();
    if (this.asked) return Promise.resolve(this.none);
    const child = this.child ?? this.start();
    if (!child) return Promise.resolve(this.none);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(this.none), READ_WAIT_MS);
      this.asked = {
        at: this.now(),
        answer: (reading) => {
          clearTimeout(timer);
          resolve(reading);
        },
      };
      try {
        child.postMessage("read");
      } catch {
        this.end();
      }
    });
  }

  dispose(): void {
    this.disposed = true;
    this.end();
  }

  private start(): HostChildProcess | undefined {
    const now = this.now();
    if (this.disposed || now < this.startAfter) return undefined;
    // The first start sets no wait, so one fault costs one reading.
    if (this.startAfter !== Number.NEGATIVE_INFINITY) {
      this.startAfter = now + this.gap;
      this.gap *= 2;
    } else this.startAfter = now;
    let child: HostChildProcess;
    try {
      child = this.spawner.spawn();
    } catch {
      return undefined;
    }
    this.child = child;
    child.onMessage((message) => {
      if (this.child !== child) return;
      const reading = this.heard(message);
      if (reading === undefined) this.end();
      else this.settle(reading);
    });
    child.onExit(() => {
      if (this.child === child) this.end();
    });
    return child;
  }

  private end(): void {
    const child = this.child;
    this.child = undefined;
    child?.kill();
    this.settle(this.none);
  }

  private settle(reading: Reading): void {
    const asked = this.asked;
    this.asked = undefined;
    asked?.answer(reading);
  }
}

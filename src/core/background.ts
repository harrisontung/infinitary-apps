/**
 * The one owner of work the core starts without waiting for it
 * (docs/background-work.md). Each piece is
 * started here under a name, its promise is kept until it ends, and
 * `settled` answers once every piece has ended, the pieces those began
 * included. `scripts/background-starts.ts` refuses a bare `void call()`
 * anywhere else in the core.
 */
export type Running = { name: string; ended: Promise<void> };

const ignore = () => {};

export class BackgroundWork {
  private readonly pieces = new Set<Running>();

  /** `within` also holds every piece started here, so its `settled` waits for them too. */
  constructor(private readonly within?: BackgroundWork) {}

  /**
   * Keeps `work`, already begun by the call that made it, until it ends. A
   * failure nobody handles is reported as an unhandled rejection, as a bare
   * `void` leaves it.
   */
  start(name: string, work: PromiseLike<unknown> | undefined): void {
    if (!work) return;
    this.hold(name, work);
    void Promise.resolve(work).then(ignore);
  }

  /** As `start`, for work whose caller also reads its answer: the same promise comes back, and a failure is the caller's. */
  keep<T>(name: string, work: Promise<T>): Promise<T> {
    this.hold(name, work);
    return work;
  }

  /** The pieces that have not ended, oldest first. */
  running(): readonly Running[] {
    return [...this.pieces];
  }

  /** Resolves, never rejecting, once every piece begun before the call has ended; one begun later holds nothing. */
  async begunSettled(): Promise<void> {
    await Promise.all(this.running().map(({ ended }) => ended));
  }

  /** Resolves, never rejecting, once no piece is running. */
  async settled(): Promise<void> {
    while (this.pieces.size > 0) await this.begunSettled();
  }

  private hold(name: string, work: PromiseLike<unknown>): void {
    const end = () => {
      this.pieces.delete(piece);
    };
    const piece: Running = { name, ended: Promise.resolve(work).then(end, end) };
    this.pieces.add(piece);
    this.within?.hold(name, work);
  }
}

/** Every piece running in this process, whichever part of the core started it. */
export const background = new BackgroundWork();

/**
 * Starts work meant to run as long as the app, such as a watch. Nothing
 * waits for it, so whoever starts it also stops it. `name` says what it is
 * for the reader of the call.
 */
export function runsWithTheApp(_name: string, work: PromiseLike<unknown> | undefined): void {
  void work;
}

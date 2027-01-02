import { contractChange, listsChange } from "@core/connection/contractChanges";
import { FILES_WAITING, type WaitingPage } from "@shared/filesWaiting";
import type { LocalWindow } from "./view/localWindow";

/** What waits in this program's reply fields (`files-waiting-elsewhere.md`). */
const WAITING = contractChange(FILES_WAITING);

/**
 * What the window beside a command's first mate says of itself
 * (./besideWindow.ts): whether it is in front, whether someone is at this
 * computer, and what waits in its cards' reply fields. The first mate forgets
 * each as the connection drops, so each is said again at the next welcome.
 */
export class BesideSays {
  private inFront = false;
  /** Whether someone is at this computer, as this program last read it. */
  private someoneHere: boolean | null = null;
  private waitingPages: WaitingPage[] = [];

  /** `welcomed` is whether the first mate is in reach and has welcomed this window. */
  constructor(
    private readonly window: Pick<LocalWindow, "dispatch" | "homeChanges">,
    private readonly welcomed: () => boolean,
  ) {}

  /**
   * The window came to the front or left it: a first mate from before
   * `inf:window:someone-here` holds a card's push to a phone while it is in
   * front (docs/phone-push.md); a newer one goes by `here`.
   */
  front(inFront: boolean): void {
    this.inFront = inFront;
    if (this.welcomed()) this.sayFront(inFront);
  }

  /**
   * Whether someone is at this computer changed (./attendance.ts): the first
   * mate holds a card's push to a phone while someone is (docs/phone-push.md).
   */
  here(someoneHere: boolean): void {
    this.someoneHere = someoneHere;
    if (this.welcomed()) this.sayHere(someoneHere);
  }

  /** What waits in this program's reply fields (./filesWaiting.ts). */
  waiting(pages: WaitingPage[]): void {
    const nothingNew = pages.length === 0 && this.waitingPages.length === 0;
    this.waitingPages = pages;
    if (!nothingNew && this.welcomed()) this.sayWaiting();
  }

  /** Says it all at a welcome. */
  again(): void {
    if (this.inFront) this.sayFront(true);
    if (this.someoneHere !== null) this.sayHere(this.someoneHere);
    this.sayWaiting();
  }

  /** A first mate from before this request refuses it, and its phone pushes as it did. */
  private sayFront(inFront: boolean): void {
    void this.window.dispatch("inf:window:front", [inFront]).catch(() => {});
  }

  /** A first mate from before this request refuses it, and holds the phone only on the front. */
  private sayHere(someoneHere: boolean): void {
    void this.window.dispatch("inf:window:someone-here", [someoneHere]).catch(() => {});
  }

  /** A first mate from before the request is not told, and its other screens show no line. */
  private sayWaiting(): void {
    if (!listsChange(this.window.homeChanges(), WAITING)) return;
    void this.window.dispatch("inf:cards:waiting", [this.waitingPages]).catch(() => {});
  }
}

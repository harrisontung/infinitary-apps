/**
 * The phone apps' one rule for reading a card nearly full screen
 * (`PhoneChrome.swift`, `PhoneChrome.kt`; docs/ios.md, "Reading a card nearly
 * full screen"), for the paired page: when the top bar, the bottom bar and a
 * footer that stays at the card's foot step aside, and when they come back.
 * Pure: it is fed the card scroller's readings and the signals that bring the
 * bars back (`./reading.ts`).
 */

/** Unbroken travel down that hides the bars, px. */
export const HIDE_TRAVEL = 40;
/** Unbroken travel up that brings them back, px. */
export const SHOW_TRAVEL = 24;
/** An upward flick at least this fast brings them back at once, px a second. */
export const SHOW_FLICK = 600;
/** Within this of the card's top the bars always show, px. */
export const TOP_SLACK = 8;
/** Within this of the card's end the bottom bar and the footer are all the way in, px. */
export const END_SLACK = 1;
/** A card that overflows its room by less than this never hides anything, px. */
export const LEAST_OVERFLOW = 120;

/** One reading of the card's scroller, px. */
export type Reading = {
  /** How far the words are scrolled from their top; past either end while the browser springs back. */
  at: number;
  /** The furthest they scroll, which is how far the card overflows its room. */
  travel: number;
  /** The last stretch of the travel, over which the footer and the bottom bar ride back in. */
  zone: number;
  /** The scroll's speed, px a second, downward positive; absent while unknown. */
  speed?: number | undefined;
};

/** What holds every bar shown: a live call, a choice that can be taken back, or a field being typed in. */
export type Pin = "call" | "undo" | "typing";

export class PhoneChrome {
  /** The bars have stepped aside. */
  hidden = false;
  /** The line about reaching the first mate's computer shows: the top bar stays, the rest may still go. */
  barHeld = false;
  /** The words stand in the end zone, the footer and the bottom bar part way in. */
  riding = false;
  private readonly pins = new Set<Pin>();
  private last: number | null = null;
  /** Travel since the last change of direction, downward positive. */
  private run = 0;

  scrolled({ at, travel, zone, speed }: Reading): void {
    // The spring back from past an end is no travel.
    const within = Math.min(Math.max(0, at), Math.max(0, travel));
    const moved = within - (this.last ?? within);
    this.last = within;
    if (moved !== 0) this.run = Math.sign(moved) === Math.sign(this.run) ? this.run + moved : moved;
    const left = travel - at;
    // While hidden only the ride moves under a coast; rest brings back the others (`rested`).
    const atEnd = left <= END_SLACK && !(this.hidden && zone > 0);
    if (this.pins.size > 0 || travel < LEAST_OVERFLOW || at <= TOP_SLACK || atEnd) {
      this.appear();
      return;
    }
    if (!this.hidden) {
      if (this.run >= HIDE_TRAVEL && left > zone) {
        this.hidden = true;
        this.run = 0;
      }
      return;
    }
    if (this.run <= -SHOW_TRAVEL || (left >= 0 && (speed ?? 0) <= -SHOW_FLICK)) {
      this.show();
      return;
    }
    this.riding = left < zone;
  }

  /** The words came to rest: in the end zone everything comes back, so nothing stays part way in. */
  rested(): void {
    if (this.hidden && this.riding) this.show();
  }

  /** A signal that brings everything back. */
  show(): void {
    this.appear();
    this.run = 0;
  }

  /** Another card shows, and its words start where they are. */
  cardChanged(): void {
    this.show();
    this.last = null;
  }

  /** The page itself moved the words: travel counts from where they stand now. */
  rebase(): void {
    this.last = null;
  }

  pin(pin: Pin, on: boolean): void {
    if (!on) {
      this.pins.delete(pin);
      return;
    }
    this.pins.add(pin);
    this.show();
  }

  /** The line about reaching the computer comes or goes. */
  reach(lineShows: boolean): void {
    if (lineShows !== this.barHeld) this.show();
    this.barHeld = lineShows;
  }

  private appear(): void {
    this.hidden = false;
    this.riding = false;
  }
}

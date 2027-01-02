/**
 * How long the pointer stays still on one task before its card is prepared
 * (docs/renderer.md, "The card you point at"). A pointer crossing a list, or
 * a list scrolled under it, changes row well within this, so it prepares
 * nothing on its way. The panel's page counts it over moves and its own
 * scrolls (`frameRealm/rowRest.ts`), the window over the scrolls around that
 * page (`plugins/point/pointedCard.ts`).
 */
export const REST_MS = 50;

export type RestClock = {
  now: () => number;
  after: (ms: number, run: () => void) => () => void;
};

export const pageClock: RestClock = {
  now: () => performance.now(),
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

import { useCallback, useEffect, useRef } from "react";
import { windowSeen } from "../ambient/windowSeen";
import { characterBehindCards, onCharacterBehindCardsChange } from "./behindCards";
import { onReducedMotionChange, prefersReducedMotion } from "./reducedMotion";

export type AnimationLoopOptions = {
  /** The home character's loops, which also stop once it has faded behind the card stack. */
  followsCards?: boolean;
};

/**
 * Whether a figure's drawing can be seen: its window can
 * (../ambient/windowSeen.ts) and the card stack does not hide it.
 */
export function figuresSeen(followsCards: boolean): boolean {
  return windowSeen.now() && !(followsCards && characterBehindCards());
}

/** Hears each change of a fact `figuresSeen` reads; returns the unsubscribe. */
export function onFiguresSeenChange(followsCards: boolean, listener: () => void): () => void {
  const unbindWindow = windowSeen.onChange(listener);
  const unbindCards = followsCards ? onCharacterBehindCardsChange(listener) : () => undefined;
  return () => {
    unbindWindow();
    unbindCards();
  };
}

/**
 * Whether a stopped figure gives back its canvas's pixels: while its page is
 * hidden or, for the home character, it is behind the card stack. While
 * nobody is present alone the page is still drawn on screen, and the
 * presence reading can reach the page up to 2 s after someone is back
 * (src/main/presenceWatch.ts), so the picture stays.
 */
export function figuresGiveBack(followsCards: boolean): boolean {
  return document.hidden || (followsCards && characterBehindCards());
}

/**
 * Gives back a canvas's pixels while `figuresGiveBack` holds: the crew's two
 * layers are each about the size of the window, and their pictures would
 * otherwise stay in the page and the GPU process unseen. Its first frame
 * seen sizes the canvas again and draws whole; that frame is an animation
 * frame, which runs before the page paints, so the canvas never shows blank.
 */
export function releaseCanvas(canvas: HTMLCanvasElement): void {
  if (canvas.width !== 0) canvas.width = 0;
  if (canvas.height !== 0) canvas.height = 0;
}

/**
 * Drives a canvas animation loop that runs only while its drawing can be
 * seen, and collapses to a single static frame under prefers-reduced-motion.
 * Each running frame calls `frame(now, true, resumed)`, `resumed` true on
 * the first frame after the loop stood unseen. The returned `step` asks for
 * one `frame(now, false, false)` soon, only while the loop is stopped
 * because nothing can be seen: such a frame keeps something other than the
 * picture current, such as a label. The loop steps once whenever it finds
 * itself unseen, which is where a figure gives back its canvas's pixels
 * (`releaseCanvas`) or, while `figuresGiveBack` does not hold, draws once on
 * a canvas that holds no picture, so it is never blank when shown. The
 * preference is read through ./reducedMotion so a review page can simulate
 * it.
 */
export function useAnimationLoop(
  frame: (now: number, paint: boolean, resumed: boolean) => void,
  resetKey: unknown,
  options: AnimationLoopOptions = {},
): () => void {
  const frameRef = useRef(frame);
  frameRef.current = frame;
  const followsCards = options.followsCards ?? false;
  const loop = useRef({ running: false, mounted: false, stepQueued: false, stood: false });

  const step = useCallback(() => {
    const state = loop.current;
    if (state.running || state.stepQueued) return;
    state.stepQueued = true;
    // Several facts changing together are one step.
    queueMicrotask(() => {
      state.stepQueued = false;
      if (state.mounted && !state.running) frameRef.current(performance.now(), false, false);
    });
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: resetKey is the caller's redraw input
  useEffect(() => {
    const state = loop.current;
    state.mounted = true;
    let raf = 0;

    const tick = (now: number) => {
      const resumed = state.stood;
      state.stood = false;
      frameRef.current(now, true, resumed);
      if (state.running && !prefersReducedMotion()) {
        raf = requestAnimationFrame(tick);
      }
    };

    const start = () => {
      if (state.running) return;
      state.running = true;
      raf = requestAnimationFrame(tick);
    };

    const stop = () => {
      state.running = false;
      cancelAnimationFrame(raf);
    };

    // Shown again after a stop, the loop draws a fresh frame, so a
    // reduced-motion still comes back current too.
    const follow = () => {
      if (figuresSeen(followsCards)) start();
      else {
        // Only standing unseen makes the next frame a resumed one: a
        // restart for a new resetKey or a motion toggle is not a gap.
        state.stood = true;
        stop();
        step();
      }
    };

    // A reduced-motion toggle repaints one fresh static frame; turning it off
    // resumes the loop.
    const onMotionChange = () => {
      stop();
      follow();
    };

    const unbindSeen = onFiguresSeenChange(followsCards, follow);
    const unbindMotion = onReducedMotionChange(onMotionChange);
    follow();

    return () => {
      stop();
      state.mounted = false;
      unbindSeen();
      unbindMotion();
    };
  }, [resetKey, followsCards]);

  return step;
}

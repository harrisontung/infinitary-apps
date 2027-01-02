import type { PanelPoint } from "@shared/personal/contracts";
import type { FrameBridgeApi } from "@shared/plugins/bridge";
import { PANEL_REST_ACTION, type PanelRest } from "@shared/plugins/panelActionIds";
import { pageClock, REST_MS, type RestClock } from "@shared/plugins/restClock";

/**
 * How old a rest is when the next move says it again. A window nobody has
 * touched for a minute prepares nothing (`app/stage/atRest.ts`) and hears no
 * move inside a frame, so a pointer that stirs on the row it was left on has
 * to say so.
 */
export const TELL_AGAIN_MS = 30_000;

/**
 * How long after a move, press or key a rest still comes of it. A list that
 * changes by itself names its rows again too, with nobody there.
 */
const HAND_MS = 1_000;

type Box = NonNullable<Parameters<PanelPoint["peekTask"]>[0]>["box"];
/** Hears which task the panel names, with its box (`createRowRest` `name`). */
export type RestOn = (taskId: string | null, box?: Box) => void;
type Place = { x: number; y: number };
const holds = (box: Box, { x, y }: Place) =>
  x >= box.left && x < box.right && y >= box.top && y < box.bottom;

/**
 * Which task a panel's page rests on, so the window can prepare the card a
 * press on it would show (docs/renderer.md, "The card you point at"). The
 * panel names the task the pointer or the keyboard is on (`point.peekTask`);
 * this says when that counts as a rest: once a pointer has been still for
 * `REST_MS`, at once for the keyboard's focus, and at once as a button goes
 * down. The window hears no move or scroll inside a frame, so only the page
 * can tell. A press lets go of the named task before its click opens it, so
 * the last rest stands until that click has been made.
 */
export function createRowRest(
  send: (rest: PanelRest) => void,
  clock: Pick<RestClock, "now" | "after"> = pageClock,
) {
  let named: { taskId: string; byKeyboard: boolean } | null = null;
  /**
   * The task the pointer is on and where it is drawn: a press is on it even
   * while the keyboard's focus names another, or the panel, which names a row
   * once, has let it go.
   */
  let under: { taskId: string; box: Box } | null = null;
  /** The task the window was last told of, and when it last heard of a hand. */
  let told: string | null = null;
  let toldAt = 0;
  let handAt = Number.NEGATIVE_INFINITY;
  const hand = () => {
    handAt = clock.now();
  };
  /** Where the pointer is, or null outside the page. */
  let pointer: Place | null = null;
  let byKeyboard = false;
  let repeating = false;
  let down = false;
  /** A pointer's rest on what is named is under way. */
  let settling = false;
  let stopTimer = () => {};
  const stopWaiting = () => {
    settling = false;
    stopTimer();
  };

  const tell = (by: "pointer" | "key" | "press", taskId: string) => {
    stopWaiting();
    told = taskId;
    const byHand = clock.now() - handAt < HAND_MS;
    if (byHand) toldAt = clock.now();
    send({ taskId, by, byHand });
  };
  const settle = () => {
    stopWaiting();
    if (named === null || down) return;
    const { taskId } = named;
    if (named.byKeyboard) {
      // A held arrow key sweeps the list as a moving pointer does.
      if (!repeating) tell("key", taskId);
    } else {
      settling = true;
      stopTimer = clock.after(REST_MS, () => tell("pointer", taskId));
    }
  };
  /** After the event that let go: a click or key opens the task within that same event. */
  const letGoSoon = () => {
    stopWaiting();
    if (told === null || down) return;
    stopTimer = clock.after(0, () => {
      told = null;
      send(null);
    });
  };
  const sweepEnded = () => {
    if (!repeating) return;
    repeating = false;
    if (named?.byKeyboard && named.taskId !== told) settle();
  };
  const pointing = (place: Place | null) => {
    byKeyboard = false;
    pointer = place;
    if (under && (place === null || !holds(under.box, place))) under = null;
  };
  const moved = () => {
    if (named === null) return;
    const said = named.taskId === told && !settling;
    if (said ? clock.now() - toldAt >= TELL_AGAIN_MS : !named.byKeyboard) settle();
  };
  return {
    /** The panel named the task it is on and that task's box, or none; a box alone is of something else pointed at. */
    name(taskId: string | null, box?: Box) {
      if (taskId === null) {
        named = null;
        if (box) under = null;
        letGoSoon();
        return;
      }
      // The keyboard's row is named again as it moves, whichever hand came last.
      const again = named?.byKeyboard && named.taskId === taskId;
      const elsewhere = box && !(pointer && holds(box, pointer));
      named = { taskId, byKeyboard: byKeyboard || Boolean(again && elsewhere) };
      if (!named.byKeyboard) under = box ? { taskId, box } : null;
      // Said again even of the task last told, which the window may have let go of since.
      settle();
    },
    moved(place: Place) {
      hand();
      pointer = place;
      moved();
    },
    wheeled: hand,
    /** The page scrolled: what is under the pointer now, it names again. */
    scrolled() {
      under = null;
      moved();
    },
    /** The pointer left what it was on, for something at `place` or none in the page. */
    leaving(place: Place | null) {
      // It has not moved, so what it was on has.
      if (place?.x === pointer?.x && place?.y === pointer?.y) under = null;
      pointing(place);
    },
    /** The pointer crossed to something at `place`, or left the page: what is named next, it names. */
    pointing,
    keyDown(repeat: boolean) {
      hand();
      byKeyboard = true;
      if (repeat) repeating = true;
      // A new key ends the sweep where it is: Enter opens the task it stopped on.
      else sweepEnded();
    },
    keyUp: sweepEnded,
    pressed() {
      hand();
      stopWaiting();
      byKeyboard = false;
      // Never the keyboard's row, which this press is not on.
      const at = under?.taskId ?? (named?.byKeyboard ? undefined : named?.taskId);
      if (at !== undefined) tell("press", at);
      down = true;
    },
    released() {
      if (!down) return;
      hand();
      down = false;
      if (named === null) letGoSoon();
      else tell(named.byKeyboard ? "key" : "pointer", named.taskId);
    },
  };
}

/** Follows the pointer and the keyboard in `doc` for `createRowRest`, telling the window over the bridge. */
export function followRowRest(doc: Document, bridge: FrameBridgeApi): RestOn {
  // A host that prepares nothing, such as a phone's, may not know the action.
  const rest = createRowRest((value) => {
    bridge.action(PANEL_REST_ACTION, value).catch(() => {});
  });
  // At capture, before the panel's own handlers let go of the row they are on.
  const hear = <K extends keyof DocumentEventMap>(
    kind: K,
    heard: (event: DocumentEventMap[K]) => void,
  ) => doc.addEventListener(kind, heard, { capture: true, passive: true });
  const placeOf = (event: PointerEvent) => ({ x: event.clientX, y: event.clientY });
  // React names an entered element as the pointer leaves the last one, so both are heard.
  hear("pointerout", (event) => rest.leaving(event.relatedTarget ? placeOf(event) : null));
  hear("pointerover", (event) => rest.pointing(placeOf(event)));
  hear("pointermove", (event) => rest.moved(placeOf(event)));
  hear("wheel", rest.wheeled);
  hear("scroll", rest.scrolled);
  hear("pointerdown", (event) => {
    if (event.button === 0) rest.pressed();
  });
  hear("pointerup", rest.released);
  hear("pointercancel", rest.released);
  hear("keydown", (event) => rest.keyDown(event.repeat));
  hear("keyup", rest.keyUp);
  return rest.name;
}

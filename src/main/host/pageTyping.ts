import { type BrowserKey, type HostTyped, type KeyStroke, strokeOf } from "../../core/browser/keys";
import { type NamedScript, namedScript } from "./namedScripts";
import type { ProtocolSend } from "./wheelScroll";

/**
 * What typing in one element of a page takes, in two ways. `focusElement`
 * readies it for text put in whole (docs/task-browser.md, "Input actions"):
 * the focus in it, and what it holds selected for the new text to replace.
 *
 * `typeKeys` types at a field's own cursor with real keys (docs/task-browser.md,
 * "Typing at the cursor"). A key goes wherever the page's focus is when it
 * arrives, and a page may move the focus at any moment, so a guard inside
 * the field's own document answers for each key as it arrives: one that
 * would land elsewhere in that document does nothing. A space on a focused
 * Pay button would press it. The guard hears no key of another document, such
 * as a frame's, so a key up is sent only once its key down reached the field:
 * when the page moves the focus there, a key down or a key up can still land
 * there on its own, and never the two that press a button.
 */

/** Shift, in the protocol's bit field of the modifier keys held. */
const SHIFT = 8;

/**
 * How long the page may take to draw the two frames before the first key. A
 * hidden page on Linux X11 or Windows draws about once a second.
 */
const DRAWN_WAIT_MS = 5_000;

export const KEYS: Record<BrowserKey, KeyStroke> = {
  Enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  Tab: { key: "Tab", code: "Tab", keyCode: 9 },
  Escape: { key: "Escape", code: "Escape", keyCode: 27 },
  Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  Delete: { key: "Delete", code: "Delete", keyCode: 46 },
  Space: { key: " ", code: "Space", keyCode: 32, text: " " },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  PageUp: { key: "PageUp", code: "PageUp", keyCode: 33 },
  PageDown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  Home: { key: "Home", code: "Home", keyCode: 36 },
  End: { key: "End", code: "End", keyCode: 35 },
};

/** One half of a key, as the page's key event. */
type KeyInput = Record<string, unknown>;

/** One key down and one key up, as the page's key events. */
export function keyInputs({
  key,
  code,
  keyCode,
  shift,
  text,
}: KeyStroke): [down: KeyInput, up: KeyInput] {
  const base = {
    key,
    code,
    windowsVirtualKeyCode: keyCode,
    ...(shift ? { modifiers: SHIFT } : {}),
  };
  return [
    { ...base, type: text ? "keyDown" : "rawKeyDown", ...(text ? { text } : {}) },
    { ...base, type: "keyUp" },
  ];
}

type Standing = { landed: boolean; stops?: "focus" | "password" };

export async function typeKeys(
  page: {
    /** Asks the session the field's document is in. */
    sendTo: ProtocolSend;
    /** Sends one half of a key to whatever has the page's focus. */
    strike: (half: KeyInput) => Promise<void>;
    alive: () => boolean;
  },
  field: { node: number; objectId: string | undefined },
  text: string,
  until: number,
): Promise<HostTyped> {
  const run = <T>(objectId: string | undefined, functionDeclaration: NamedScript, how: object) =>
    page
      .sendTo<{ result?: T }>("Runtime.callFunctionOn", { objectId, functionDeclaration, ...how })
      .then((answer) => answer.result);
  const ask = async <T>(objectId: string | undefined, code: NamedScript): Promise<T | undefined> =>
    (await run<{ value?: T }>(objectId, code, { returnByValue: true }))?.value;

  if ((await ask<boolean>(field.objectId, namedScript("isPassword"))) === true) {
    return { typed: 0, stopped: "password" };
  }
  await page.sendTo("DOM.focus", { backendNodeId: field.node });
  let waited: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    run(field.objectId, namedScript("fieldDrawn"), { awaitPromise: true }).catch(() => undefined),
    new Promise((resolve) => {
      waited = setTimeout(resolve, Math.min(DRAWN_WAIT_MS, until - Date.now()));
    }),
  ]);
  clearTimeout(waited);
  const guard = (await run<{ objectId?: string }>(field.objectId, namedScript("guardTyping"), {}))
    ?.objectId;
  // A page that moved on took the field and its guard with it: asking then
  // fails. One that a key closed cannot be asked, and that key reached it.
  const look = async (): Promise<Standing | undefined> =>
    page.alive()
      ? ask<Standing>(guard, namedScript("typingStands")).catch(() => undefined)
      : { landed: true, stops: "focus" };
  try {
    const characters = Array.from(text);
    let standing = await look();
    for (const [typed, character] of characters.entries()) {
      if (Date.now() > until) return { typed, stopped: "time" };
      if (!standing || standing.stops) return { typed, stopped: standing?.stops ?? "focus" };
      const [down, up] = keyInputs(strokeOf(character));
      await page.strike(down);
      standing = await look();
      if (!standing?.landed) return { typed, stopped: standing?.stops ?? "focus" };
      // This character counts, and the top of the loop ends the typing.
      if (standing.stops) continue;
      await page.strike(up);
      standing = await look();
    }
    return { typed: characters.length };
  } finally {
    await ask(guard, namedScript("endTyping")).catch(() => undefined);
  }
}

/** One element of a page, over the session of the document that holds it. */
export type PageElement = {
  /** The engine's own focus, which it refuses to an element that takes none. */
  focus(): Promise<unknown>;
  /** Runs a function in the page with the element as its `this`, and gives what it answers. */
  call(functionDeclaration: NamedScript): Promise<unknown>;
};

/** Focuses an element and, with `selectAll`, readies it so that typed text takes the place of what it holds. */
export async function focusElement(
  element: PageElement,
  options?: { selectAll?: boolean },
): Promise<void> {
  try {
    await element.focus();
  } catch (error) {
    // Only for text: a key pressed on a button there would be typed into the editor.
    if (!options?.selectAll || (await element.call(namedScript("focusInEditor"))) !== true)
      throw error;
  }
  if (options?.selectAll) await element.call(namedScript("selectAll"));
}

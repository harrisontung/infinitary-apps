import type { HostEditorReplace } from "@core/host";
import type { SessionSend } from "./taskBrowserFrames";
import type { ProtocolSend } from "./wheelScroll";

/**
 * Filling a code editor (docs/task-browser.md, "A code editor").
 *
 * Monaco, CodeMirror 5 and Ace keep their text in a model of their own and
 * take input through a small element that holds none or a little of it.
 * Selecting what that element holds selects nothing of the model, so text
 * typed next lands beside the old body. They answer the page's select-all
 * key, a paste and a copy from the model, whatever part of it is drawn, so
 * the host replaces with those and reads the model back the same way.
 *
 * CodeMirror 6 is absent on purpose: its text is an editable region of the
 * page, which ordinary filling replaces.
 */

/** The element each editor takes input through; its search box and other widgets are ordinary fields. */
const EDITOR_INPUTS = [
  ".monaco-editor textarea.inputarea",
  // Monaco's input since it took up the browser's EditContext.
  ".monaco-editor .native-edit-context",
  ".CodeMirror > div > textarea",
  ".ace_editor > textarea.ace_text-input",
].join(", ");

/** The key editors take select all with, by the platform they read off the page. */
const EDITOR_KEYS = `function () {
  if (!this.matches || !this.matches(${JSON.stringify(EDITOR_INPUTS)})) return null;
  return /Mac/.test(navigator.platform) ? "meta" : "control";
}`;

// i18n-exempt: a script the page runs, never words a person reads
const EDITOR_ROOT = `function () {
  if (!this.matches || !this.matches(${JSON.stringify(EDITOR_INPUTS)})) return null;
  return this.closest(".monaco-editor, .CodeMirror, .ace_editor");
}`;

// i18n-exempt: a script the page runs, never words a person reads
const HOLDS_FOCUS = `function () {
  return this.isConnected && this.getRootNode().activeElement === this;
}`;

/**
 * A paste made for this element alone. Typed text would not do: Monaco takes
 * it a character at a time, closing brackets and indenting lines of its own.
 */
const PASTE = `function (text) {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", text);
  this.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true, composed: true }),
  );
}`;

/**
 * What the editor would copy, asked with an event of the host's own: the
 * browser runs no copy for it, so the person's clipboard is never read or
 * written. An editor that leaves the copy to the browser (CodeMirror 5)
 * holds the selected text in its input instead.
 */
const SELECTED_TEXT = `function () {
  if (!this.isConnected) return null;
  const clipboardData = new DataTransfer();
  const copy = new ClipboardEvent("copy", { clipboardData, bubbles: true, cancelable: true, composed: true });
  this.dispatchEvent(copy);
  if (copy.defaultPrevented) return clipboardData.getData("text/plain");
  return typeof this.value === "string" ? this.value : null;
}`;

/**
 * Entered first when the text wanted is empty or a single line. With nothing
 * selected an editor copies the caret's own line, so on a page that ignores
 * select all, one line reads back alike from an unreplaced body. Two lines
 * cannot; once these read back, the whole body is what is selected.
 */
const STAND_IN = "0\n0";
const readsAsOneLine = (text: string): boolean => !text.slice(0, -1).includes("\n");

const MODIFIERS = { control: 2, meta: 4 } as const;

/** An editor keeps line ends of its own, and copies with the system's. */
const lines = (text: string): string => text.replace(/\r\n?/g, "\n");

/**
 * How long a document may take over the two frames the reading waits for. A
 * hidden page on Linux X11 or Windows draws about once a second, and a window
 * just made on Linux X11 draws nothing for several seconds.
 */
export const EDITOR_DRAWN_MS = 10_000;

/** An element of the page, by its object there and the session of the document that holds it. */
export type PageElement = { objectId: string; sessionId: string | undefined };

async function ask<T>(
  sendTo: SessionSend,
  element: PageElement,
  functionDeclaration: string,
  ...values: string[]
): Promise<T | undefined> {
  const answered = await sendTo<{ result?: { value?: T } }>(
    "Runtime.callFunctionOn",
    {
      objectId: element.objectId,
      functionDeclaration,
      arguments: values.map((value) => ({ value })),
      returnByValue: true,
    },
    element.sessionId,
  );
  return answered.result?.value;
}

/** The whole editor an input belongs to, for an input with no size of its own; undefined for any other element. */
export async function editorAround(
  sendTo: SessionSend,
  element: PageElement,
): Promise<PageElement | undefined> {
  const { result } = await sendTo<{ result?: { objectId?: string } }>(
    "Runtime.callFunctionOn",
    { objectId: element.objectId, functionDeclaration: EDITOR_ROOT },
    element.sessionId,
  );
  return result?.objectId ? { ...element, objectId: result.objectId } : undefined;
}

/**
 * Replace everything the editor holds with `text`, then read it back.
 * `drawn` waits for the next frames of the document that holds the editor,
 * since a page that answers a change by setting the editor's text does it
 * after the change's own event, and a frame from another site draws in no
 * order with the page around it. It answers false when they did not come: the
 * text may still change, so whatever would read back then confirms nothing.
 */
export async function replaceInEditor(
  page: {
    /** The page's own session: keys go to whichever frame holds the focus. */
    send: ProtocolSend;
    sendTo: SessionSend;
    press: (key: "Backspace" | "ArrowRight") => Promise<void>;
    drawn: () => Promise<boolean>;
    /** Aborted once whoever asked was answered for: the page may be someone else's by then. */
    ends: AbortSignal;
  },
  element: PageElement,
  text: string,
): Promise<HostEditorReplace> {
  const sendTo: SessionSend = async (method, params, sessionId) => {
    page.ends.throwIfAborted();
    return page.sendTo(method, params, sessionId);
  };
  const press = async (key: "Backspace" | "ArrowRight"): Promise<void> => {
    page.ends.throwIfAborted();
    await page.press(key);
  };
  const key = await ask<keyof typeof MODIFIERS | null>(sendTo, element, EDITOR_KEYS);
  if (!key) return "not-an-editor";
  const holdsFocus = () => ask<boolean>(sendTo, element, HOLDS_FOCUS);

  /** False, with no key sent, when the page keeps the focus elsewhere: the keys would land there. */
  const selectAll = async (): Promise<boolean> => {
    await sendTo("DOM.focus", { objectId: element.objectId }, element.sessionId);
    if (!(await holdsFocus())) return false;
    const a = {
      key: "a",
      code: "KeyA",
      windowsVirtualKeyCode: 65,
      modifiers: MODIFIERS[key],
    };
    page.ends.throwIfAborted();
    await page.send("Input.dispatchKeyEvent", { ...a, type: "rawKeyDown" });
    // Sent whatever `ends` says by now: the key would stay held down.
    await page.send("Input.dispatchKeyEvent", { ...a, type: "keyUp" });
    return true;
  };
  /** The whole body, once the page has answered the change; null when it did not draw or cannot be read. */
  const body = async (): Promise<string | null> => {
    if (!(await page.drawn())) return null;
    if (!(await selectAll())) return null;
    const selected = await ask<string | null>(sendTo, element, SELECTED_TEXT);
    return typeof selected === "string" ? lines(selected) : null;
  };

  const wanted = lines(text);
  const paste = async (entry: string): Promise<boolean> => {
    await ask(sendTo, element, PASTE, entry);
    return (await body()) === entry;
  };
  if (!(await selectAll())) return "unverified";
  let replaced = !readsAsOneLine(wanted) || (await paste(STAND_IN));
  if (replaced && wanted) replaced = await paste(wanted);
  else if (replaced) {
    await press("Backspace");
    const left = await body();
    // The caret's line of an empty body, with the line end some editors add.
    replaced = left === "" || left === "\n";
  }
  // The body is left selected by the reading: a key pressed next would replace it.
  if (await holdsFocus()) await press("ArrowRight");
  return replaced ? "replaced" : "unverified";
}

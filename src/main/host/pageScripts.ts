/**
 * The scripts a task page's commands run in it (docs/task-browser.md, "The
 * page itself"), beside the page's guard (`./pageGuard.ts`). Commands name
 * them (`./namedScripts.ts`). They are kept as text with no other import, since
 * the extension in the person's own Chrome is built with its own copy of them:
 * a change here reaches that browser only once its extension updates.
 */

/**
 * Select what a field holds, so the text typed next replaces it. With all of
 * a frame's text selected, the engine selects the frame itself in an editor
 * around it and gives that editor the focus, where typing would replace the
 * frame: the text is deleted in place instead and the frame takes the focus
 * back, which it does only through its window, since its document still counts
 * the field as focused.
 */
// i18n-exempt: a script the page runs
export const SELECT_ALL = `function () {
  if (typeof this.select === "function") { this.select(); return; }
  const focused = document.hasFocus();
  const range = document.createRange();
  range.selectNodeContents(this);
  const selection = getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  if (!focused || document.hasFocus()) return;
  document.execCommand("delete");
  window.focus();
  this.focus();
}`;

/**
 * Focus the editor an editable part sits in, with the caret at the part's
 * end: the engine focuses an editor whole, never a part of it. Answers
 * whether the part's editor has the focus now.
 */
// i18n-exempt: a script the page runs
export const FOCUS_IN_EDITOR = `function () {
  if (!this.isContentEditable) return false;
  let editor = this;
  while (editor.parentElement && editor.parentElement.isContentEditable) editor = editor.parentElement;
  if (editor === this) return false;
  editor.focus();
  if (editor.getRootNode().activeElement !== editor) return false;
  const selection = getSelection();
  selection.selectAllChildren(this);
  selection.collapseToEnd();
  return true;
}`;

/**
 * Put files in a file field from their bytes, as a person's pick would
 * announce it: for a browser that gives its driver no path to set one by.
 */
export const GIVE_FILES = `function (files) {
  if (!(this instanceof HTMLInputElement) || this.type !== "file") return false;
  const given = new DataTransfer();
  for (const { name, type, data } of files) {
    const bytes = Uint8Array.from(atob(data), (each) => each.charCodeAt(0));
    given.items.add(new File([bytes], name, { type }));
  }
  this.files = given.files;
  this.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  this.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}`;

/** What an editable element is, never what it holds (`./pageField.ts`). */
export const FIELD_FACTS = `function () {
  const tag = this.localName;
  if (tag === "input" || tag === "textarea") {
    if (this.disabled || this.readOnly) return null;
    return { tag, type: this.type, mode: this.inputMode, autocomplete: this.autocomplete };
  }
  return this.isContentEditable ? { tag: "editable" } : null;
}`;

/** The element with the focus in a document or a shadow root. */
export const ACTIVE_ELEMENT = "function () { return this.activeElement; }"; // i18n-exempt: a script the page runs

/** Whether a field hides what it holds (`./pageTyping.ts`). */
// i18n-exempt: a script the page runs
export const IS_PASSWORD = `function () { return this.type === "password"; }`;

/**
 * Two frames, by when a page that selects the field's text once it has the
 * focus has done so. They are the frames of the field's own document, which
 * may be a frame inside the one `pageDrawn` (`./pageProtocol.ts`) asks.
 */
// i18n-exempt: a script the page runs
export const FIELD_DRAWN = `function () {
  const view = this.ownerDocument.defaultView;
  return new Promise((done) =>
    view.requestAnimationFrame(() => view.requestAnimationFrame(() => done(true))));
}`;

/**
 * Typing at a field's cursor (`./pageTyping.ts`): puts the cursor after what the page selected, so the first key adds to the
 * field rather than replacing it, then guards the document's keys until
 * `end`: each of the browser's key events there that is not the field's own is
 * cancelled before the control it was meant for hears it. `next` says why the
 * next key must wait, if it must, and whether a character has reached the field
 * since it was last asked: by its key press, which the field does not get when
 * the page moves the focus as it hears the key down, or by a key down the page
 * answers itself, which it cancels and no key press follows.
 * At the window an event names the outermost element that holds the field's
 * shadow root, so the field's own root says which of its elements has the
 * focus.
 */
// i18n-exempt: a script the page runs
export const GUARD_TYPING = `function () {
  const field = this;
  const page = field.ownerDocument;
  const view = page.defaultView;
  const root = field.getRootNode();
  let outer = field;
  // A document's own 'host' is the page's form, image or frame of that name.
  for (let up = root; up instanceof ShadowRoot; up = outer.getRootNode()) outer = up.host;
  const stops = () => {
    if (field.type === "password") return "password";
    if (root.activeElement !== field || !page.hasFocus()) return "focus";
  };
  const selection = view.getSelection();
  if (!stops() && selection.type === "Range") selection.modify("move", "forward", "character");
  let down;
  let pressed = false;
  const guard = (event) => {
    if (!event.isTrusted) return;
    const lands = event.target === outer && !stops();
    if (event.type === "keydown") down = lands ? event : undefined;
    if (event.type === "keypress") pressed = lands;
    if (lands) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const kinds = ["keydown", "keypress", "keyup"];
  for (const kind of kinds) view.addEventListener(kind, guard, true);
  return {
    next: () => {
      const landed = pressed || down?.defaultPrevented === true;
      down = undefined;
      pressed = false;
      return { landed, stops: stops() };
    },
    end: () => {
      for (const kind of kinds) view.removeEventListener(kind, guard, true);
    },
  };
}`;

/** What `GUARD_TYPING`'s own object says of the next key. */
export const TYPING_STANDS = "function () { return this.next(); }"; // i18n-exempt: a script the page runs

/** Take `GUARD_TYPING`'s guard out of the document. */
export const END_TYPING = "function () { this.end(); }"; // i18n-exempt: a script the page runs

/** Lay out an element's document as it is now (`PageFrames.layOut`). */
export const LAY_OUT =
  "function () { this.ownerDocument.documentElement.getBoundingClientRect(); }"; // i18n-exempt: a script the page runs

/** Two frames: the one in flight, then one drawn with the document as it is now. */
export const TWO_FRAMES =
  "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))"; // i18n-exempt: a script the page runs

/** Whether the pointer is over anything in a document. */
export const POINTER_IS_OVER = "document.querySelector(':hover') !== null"; // i18n-exempt: a script the page runs

/** A document itself, to start from. */
export const THE_DOCUMENT = "document";

/** A document's title. */
export const THE_TITLE = "document.title";

/** Nothing: a round trip on a document's own channel. */
export const ROUND_TRIP = "0";

/** Scroll a document to a place at once. */
export function scrollToScript(x: number, y: number): string {
  return `window.scrollTo({ left: ${x}, top: ${y}, behavior: "instant" })`;
}

/**
 * Every page draws its dropdowns' lists itself, Chromium's in-page list,
 * rather than as a Mac's own menu: that menu is a window of its own, which
 * closes at once beside a hidden page and is never in the page's pictures
 * (docs/task-browser.md, "The page itself"). The rule sits in a layer and is
 * important, so a site's own styles do not win it back.
 */
export const IN_PAGE_LISTS = `(() => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync("@layer infinitary-lists { select, ::picker(select) { appearance: base-select !important; } }");
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
})();`;

/**
 * Tells a document's guard (`pickerGuard`) whether the captain holds the
 * browser. `window` is the one name for the document's own global the
 * page's script cannot replace, so the key never reaches that script.
 */
export function holdScript(answerName: string, holdKey: string, held: boolean): string {
  return `try { window[${JSON.stringify(answerName)}]("hold", ${held}, ${JSON.stringify(holdKey)}); } catch {}`;
}

/**
 * The host's answer to a document's ask (`pickerGuard`, docs/task-browser.md,
 * "A site's asks"), by the ask's number, with the key as a hold has it: a
 * page that finds the answer function and calls it itself answers nothing.
 */
export function answerScript(
  answerName: string,
  hostKey: string,
  n: number,
  allow: boolean,
): string {
  return `try { window[${JSON.stringify(answerName)}](${n}, ${allow}, ${JSON.stringify(hostKey)}); } catch {}`;
}

/**
 * Keeps a page in the person's own Chrome, and each worker it starts, from
 * opening a socket to these names or any name under one (docs/task-browser.md,
 * "The person's own Chrome"). Chrome holds every other request for the app
 * before it leaves, and never a socket's, so this runs before any script of
 * the page's and calls only what the browser gave.
 */
export function socketGuard(names: readonly string[]): string {
  // i18n-exempt: code the page runs, never shown
  return `(() => {
  const names = ${JSON.stringify(names.join(","))}.split(",");
  const { apply, construct } = Reflect;
  const Address = URL, Refused = DOMException, Wrapped = Proxy;
  const getter = (owner, name) => Object.getOwnPropertyDescriptor(owner, name).get;
  const nameOf = getter(Address.prototype, "hostname"), addressOf = getter(Address.prototype, "href");
  const ends = String.prototype.endsWith, part = String.prototype.slice;
  // What an address with no site of its own starts from, read only once one
  // asks: a worker that still waits to run, as this does, takes its whole
  // page down when its place is read.
  const page = globalThis.document;
  const baseOf = page ? getter(Node.prototype, "baseURI") : getter(WorkerGlobalScope.prototype, "location");
  const startOf = page ? undefined : getter(WorkerLocation.prototype, "href");
  const base = () => (page ? apply(baseOf, page, []) : apply(startOf, apply(baseOf, globalThis, []), []));
  // The whole address the browser is then given, so what is judged is where it goes.
  const judged = (text) => {
    let to;
    try { to = new Address(text, base()); }
    catch { throw new Refused("The address is not valid.", "SyntaxError"); }
    let host = apply(nameOf, to, []);
    if (apply(ends, host, ["."])) host = apply(part, host, [0, -1]);
    for (let i = 0; i < names.length; i++) {
      if (names[i] !== "" && (host === names[i] || apply(ends, host, ["." + names[i]])))
        throw new Refused("This page may not connect there.", "SecurityError");
    }
    return apply(addressOf, to, []);
  };
  const each = ["WebSocket", "WebSocketStream", "WebTransport"];
  for (let i = 0; i < each.length; i++) {
    const own = globalThis[each[i]];
    if (typeof own !== "function") continue;
    const guarded = new Wrapped(own, {
      __proto__: null,
      construct(target, args, by) {
        // Read once, so an address that changes as it is read is the one judged.
        if (args.length > 0) args[0] = judged(\`\${args[0]}\`);
        return construct(target, args, by);
      },
    });
    Object.defineProperty(own.prototype, "constructor", { __proto__: null, value: guarded, writable: true, configurable: true });
    Object.defineProperty(globalThis, each[i], { __proto__: null, value: guarded, writable: true, configurable: true });
  }
})();`;
}

/**
 * Finds the scroller a wheel at this point can still move, and arms a wait
 * for that scroller's next scroll end. Returns false when nothing there can
 * move. A document scroll ends on the document, so that target accepts the
 * document as well. Any other scroller's end is ignored.
 */
export function canStillScrollExpression(
  direction: "up" | "down",
  x: number,
  y: number,
  boundMs: number,
): string {
  return `(() => {
    const direction = ${JSON.stringify(direction)};
    const epsilon = 1;
    const canMove = (node) => {
      if (!node) return false;
      const max = node.scrollHeight - node.clientHeight;
      if (max <= epsilon) return false;
      const top = node.scrollTop;
      const reversed = top < -epsilon || getComputedStyle(node).flexDirection === "column-reverse";
      if (reversed) return direction === "down" ? top < -epsilon : top > -max + epsilon;
      return direction === "down" ? top < max - epsilon : top > epsilon;
    };
    const scrolls = (node) => {
      if (node === document.scrollingElement || node === document.documentElement) return true;
      const overflow = getComputedStyle(node).overflowY;
      return overflow === "auto" || overflow === "scroll" || overflow === "overlay";
    };
    let target = null;
    let node = document.elementFromPoint(${x}, ${y});
    while (node) {
      if (scrolls(node) && canMove(node)) { target = node; break; }
      node = node.parentElement;
    }
    if (!target) return false;
    const documentScroller =
      target === document.documentElement ||
      target === document.scrollingElement ||
      target === document.body;
    return (async () => new Promise((done) => {
      const onEnd = (event) => {
        const scrolled = event.target;
        const ours =
          scrolled === target ||
          (documentScroller &&
            (scrolled === document ||
              scrolled === document.documentElement ||
              scrolled === document.scrollingElement));
        if (!ours) return;
        removeEventListener("scrollend", onEnd, { capture: true });
        done(true);
      };
      addEventListener("scrollend", onEnd, { capture: true });
      setTimeout(() => {
        removeEventListener("scrollend", onEnd, { capture: true });
        done(false);
      }, ${boundMs});
    }))();
  })()`;
}

/** How far from its place a move may be heard: a page hears whole points, and a scaled frame's are rounded once more. */
const SAME_PLACE_PX = 2;

/** How long a document listens for a move that went elsewhere. */
const LISTENS_MS = 1_000;

/** A promise a document keeps once a move reaches a point of its view. */
export function heardAt({ x, y }: { x: number; y: number }): string {
  // i18n-exempt: a script the page runs
  return `new Promise((heard) => {
    addEventListener("mousemove", ({ clientX, clientY }) => {
      if (Math.max(Math.abs(clientX - ${x}), Math.abs(clientY - ${y})) <= ${SAME_PLACE_PX}) heard();
    }, { capture: true, signal: AbortSignal.timeout(${LISTENS_MS}) });
  })`;
}

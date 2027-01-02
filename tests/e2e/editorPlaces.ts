/**
 * Every pairing of a way a page lets a person type and a place it puts that
 * in, empty and holding text (tests/e2e/task-browser-editors.spec.ts). The
 * page is plain HTML, so the engine under test says what takes typing.
 */

export type EditorPlace = {
  /** Its place among the pairs, which its markup and its name (`Box <at>`) carry. */
  at: number;
  kind: string;
  place: string;
  /** What it holds before anyone types: digits, which every kind of field takes. */
  held: string;
  html: string;
};

type Markup = (attributes: string, held: string) => string;

const written = (tag: string, how = "contenteditable"): Markup => {
  return (attributes, held) => `<${tag} ${how} ${attributes}>${held}</${tag}>`;
};

const STYLE =
  "<style>[data-at] { display: inline-block; min-width: 40px; min-height: 18px }</style>";

/** A document as an attribute holds it. */
const quoted = (html: string): string => html.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

const frameOf = (html: string): string =>
  `<iframe srcdoc="${quoted(`<!doctype html>${STYLE}${html}`)}" style="height: 60px"></iframe>`;

const KINDS: Record<string, Markup> = {
  "an editable element": written("div"),
  "an editable span": written("span"),
  "a plain-text element": written("div", 'contenteditable="plaintext-only"'),
  "an element editable by style": written("div", 'style="-webkit-user-modify: read-write"'),
  "an editable heading": written("h3"),
  "an editable paragraph": written("p"),
  "an editable list item": (a, held) => `<ul>${written("li")(a, held)}</ul>`,
  "an editable cell": (a, held) => `<table><tr>${written("td")(a, held)}</tr></table>`,
  ...Object.fromEntries(
    ["textbox", "combobox", "group", "article", "application", "tab", "treeitem", "button"].map(
      (role): [string, Markup] => [
        `role ${role}`,
        written("div", `contenteditable role="${role}"`),
      ],
    ),
  ),
  "a text input": (a, held) => `<input ${a} value="${held}">`,
  "a search input": (a, held) => `<input type="search" ${a} value="${held}">`,
  "a number input": (a, held) => `<input type="number" ${a} value="${held}">`,
  "a password input": (a, held) => `<input type="password" ${a} value="${held}">`,
  "a text area": (a, held) => `<textarea ${a}>${held}</textarea>`,
  "a frame's editable body": (a, held) => frameOf(`<body contenteditable ${a}>${held}`),
  "a frame in design mode": (a, held) =>
    frameOf(`<body ${a}>${held}<script>document.designMode = "on"</script>`),
};

const role = (name: string) => (inner: string) =>
  `<div role="${name}" tabindex="0">Go ${inner}</div>`;

/** Where a page on another site starts, which `pageOfEditors` puts in. */
const ELSEWHERE = "http://elsewhere.invalid/";

const PLACES: Record<string, (inner: string) => string> = {
  "the page": (inner) => inner,
  "a label": (inner) => `<label>Words ${inner}</label>`,
  "a drawn button": role("button"),
  "a button": (inner) => `<button type="button">Go ${inner}</button>`,
  "a link": (inner) => `<a href="/x">Go ${inner}</a>`,
  "a heading": role("heading"),
  "a tab": role("tab"),
  "a tree's item": role("treeitem"),
  "a menu's item": role("menuitem"),
  "a drawn checkbox": role("checkbox"),
  "a list's option": (inner) => `<div role="listbox">${role("option")(inner)}</div>`,
  "a drawn list": (inner) => `<div role="combobox" aria-expanded="false">${inner}</div>`,
  "a drawn field": (inner) => `<div role="textbox">${inner}</div>`,
  "a table": (inner) => `<table><tr><td>Words</td><td>${inner}</td></tr></table>`,
  "a part of no role": (inner) => `<div role="none">${inner}</div>`,
  "a shadow tree": (inner) => `<div data-shadow>${inner}</div>`,
  "a dialog": (inner) => `<dialog open style="position: static">${inner}</dialog>`,
  "an editor": (inner) => `<div contenteditable>Words ${inner}</div>`,
  "a card in an editor": (inner) =>
    `<div contenteditable>Words <div contenteditable="false">Card ${inner}</div></div>`,
  "a card in an empty editor": (inner) =>
    `<div contenteditable><div contenteditable="false">${inner}</div></div>`,
  "a frame": frameOf,
  "another site's frame": (inner) =>
    `<iframe src="${ELSEWHERE}?${encodeURIComponent(inner)}" style="height: 60px"></iframe>`,
};

export function editorPlaces(): EditorPlace[] {
  const found: EditorPlace[] = [];
  for (const [place, around] of Object.entries(PLACES)) {
    for (const [kind, markup] of Object.entries(KINDS)) {
      for (const filled of [false, true]) {
        const at = found.length;
        const held = filled ? `${10_000 + at}` : "";
        const inner = markup(`data-at="${at}" aria-label="Box ${at}"`, held);
        found.push({ at, kind, place, held, html: around(inner) });
      }
    }
  }
  return found;
}

/** A page that shows some pairs; `elsewhere` is an address on another site, which answers `framedEditor`. */
export function pageOfEditors(places: readonly EditorPlace[], elsewhere: string): string {
  return `<!doctype html><meta charset="utf-8"><title>Editors</title>${STYLE}${places
    .map(({ html }) => `<section>${html.replaceAll(ELSEWHERE, elsewhere)}</section>`)
    .join("\n")}
<script>
for (const host of document.querySelectorAll("[data-shadow]")) {
  const inside = [...host.childNodes];
  host.attachShadow({ mode: "open" }).append(document.querySelector("style").cloneNode(true), ...inside);
}
</script>`;
}

/** The other site's answer to a frame's address: the page around it asks what it holds by a message. */
export function framedEditor(url: string): string {
  return `<!doctype html><meta charset="utf-8">${STYLE}${decodeURIComponent(new URL(url, ELSEWHERE).search.slice(1))}
<script>addEventListener("message", async ({ ports }) => ports[0]?.postMessage(await ${READ_PAGE}));</script>`;
}

/** What the page itself says of one editor: whether typing goes into it, and the text it holds. */
export type EditorOnPage = { at: number; takesTyping: boolean; text: string };

/** What one document of the page says of each editor in it. Runs in the page, so it stands alone. */
function readEditors(): EditorOnPage[] {
  const found: EditorOnPage[] = [];
  const read = (root: Document | ShadowRoot): void => {
    for (const element of root.querySelectorAll<HTMLElement>("*")) {
      if (element.shadowRoot) read(element.shadowRoot);
      if (element.dataset?.at === undefined) continue;
      const field = "value" in element && typeof element.value === "string";
      element.focus();
      found.push({
        at: Number(element.dataset.at),
        // The engine focuses what typing goes into, never an element inside it, and says
        // `isContentEditable` of no element only a style makes editable.
        takesTyping:
          root.activeElement === element &&
          (field ||
            element.isContentEditable ||
            getComputedStyle(element).getPropertyValue("-webkit-user-modify") !== "read-only"),
        text: (field ? String(element.value) : element.innerText).trim(),
      });
    }
  };
  read(document);
  return found;
}

/**
 * What the page and every frame in it say of their editors, for `onPage`
 * (tests/e2e/taskBrowser.ts), which reads a page's own document alone on
 * either engine.
 */
export const READ_PAGE = `(async function readPage() {
  const frames = [];
  const find = (root) => {
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) find(element.shadowRoot);
      if (element.localName === "iframe") frames.push(element);
    }
  };
  find(document);
  const own = (${readEditors.toString()})();
  const framed = frames.map((frame) => {
    if (frame.contentDocument) return frame.contentWindow.eval("(" + readPage + ")()");
    const { port1, port2 } = new MessageChannel();
    frame.contentWindow.postMessage("read", "*", [port2]);
    return new Promise((done) => {
      port1.onmessage = ({ data }) => done(data);
    });
  });
  return [own, ...(await Promise.all(framed))].flat();
})()`;

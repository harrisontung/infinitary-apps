import { FRAME_BRIDGE_VERSION } from "@shared/plugins/bridge";
import { frameCsp } from "@shared/plugins/containment";
import { buildFrameDocument } from "@shared/plugins/frameDocument";
import { expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { cardStylesheet } from "../../src/renderer/src/cards/prototypeSrcdoc";

/**
 * Copy on a card's block of exact text (#501: a card held a ready-to-send
 * email, and the author selected it by hand, expecting one click to copy the
 * exact block, without sending it or risking missed lines). A block marked
 * `data-inf-copy` gets the bridge's own Copy; a person's press puts the
 * block's shown text on the clipboard as plain text, every line, blank line
 * and indent, without the button's word or a hidden part, and a card's own
 * script cannot press it. The body goes through the real bridge, frame
 * document and card stylesheet in a sandboxed frame, as a card's mount draws
 * it; the clipboard is headless Chromium's own, read back by a paste.
 */

const FRAME = "block-copy";

const BODY = `
  <p>I drafted the reply to the venue below. Nothing is sent.</p>
  <div data-inf-copy id="email"><p>Hi Dana,</p><p>Thanks for holding the hall for <b>March 14</b>.</p><p>Best,<br>Sam</p></div>
  <pre class="inf-mono" data-inf-copy id="command">cd ~/venue-site

  npm run build<span hidden> --secret</span>
	rsync -a dist/ host:/srv/venue</pre>
  <p id="plain">An explanation that is not marked.</p>
  <p><button type="button" data-inf-action="later">Later</button></p>`;

// Worked out from BODY as a person sees it: a paragraph break is one blank
// line, <br> one line break, and the hidden part shows nothing.
const EMAIL = "Hi Dana,\n\nThanks for holding the hall for March 14.\n\nBest,\nSam";
const COMMAND = "cd ~/venue-site\n\n  npm run build\n\trsync -a dist/ host:/srv/venue";

/** The body's own script, which presses Copy on the command the only ways a script can. */
const SCRIPT = `window.pressByScript = function () {
  var button = document.querySelector("#command > [data-inf-copy-button]");
  button.click();
  button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
};`;

async function scriptHash(script: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script));
  return `sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`;
}

type Heard = { type: string; text?: string };

/** The card in its frame; `past` locks it as a past card's mount does, with no answers to fill. */
async function mount(past = false): Promise<Heard[]> {
  const frameDocument = buildFrameDocument({
    csp: frameCsp([await scriptHash(SCRIPT)]),
    theme: "dark",
    style: cardStylesheet(),
    html: BODY,
    script: SCRIPT,
  });
  const frame = document.createElement("iframe");
  frame.name = FRAME;
  frame.title = FRAME;
  frame.setAttribute("sandbox", "allow-scripts");
  frame.style.cssText = "width:600px;height:420px;border:0";
  const heard: Heard[] = [];
  addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow) return;
    const data = event.data as Heard & { document?: unknown };
    heard.push(data);
    if (data.type !== "ready") return;
    frame.contentWindow?.postMessage(
      { fm: FRAME_BRIDGE_VERSION, type: "keys", pictures: true, escape: false },
      "*",
    );
    frame.contentWindow?.postMessage(
      { fm: FRAME_BRIDGE_VERSION, type: "initialize", document: data.document },
      "*",
    );
    if (past)
      frame.contentWindow?.postMessage(
        { fm: FRAME_BRIDGE_VERSION, type: "form", fill: null, readOnly: true },
        "*",
      );
  });
  frame.srcdoc = frameDocument;
  document.body.replaceChildren(frame);
  return heard;
}

function inFrame<T>(read: () => T): Promise<T> {
  return commands.evaluateInFrame(FRAME, read.toString()) as Promise<T>;
}

const modifier = navigator.platform.includes("Mac") ? "Meta" : "Control";

/** What the clipboard holds, as plain text and as rich text, read back by pasting into a field of the test's own. */
async function clipboard(): Promise<{ plain: string; html: string }> {
  const sink = document.createElement("div");
  sink.contentEditable = "true";
  Object.assign(sink.style, {
    position: "fixed",
    left: "0",
    bottom: "0",
    width: "240px",
    height: "40px",
  });
  document.body.append(sink);
  let read: { plain: string; html: string } | undefined;
  sink.addEventListener(
    "paste",
    (event) => {
      read = {
        plain: event.clipboardData?.getData("text/plain") ?? "",
        html: event.clipboardData?.getData("text/html") ?? "",
      };
      event.preventDefault();
    },
    { once: true },
  );
  sink.focus();
  await userEvent.keyboard(`{${modifier}>}v{/${modifier}}`);
  await expect.poll(() => read).toBeDefined();
  sink.remove();
  return read ?? { plain: "", html: "" };
}

/** Each Copy's block and words, as drawn. */
function copies() {
  return inFrame(() =>
    [...document.querySelectorAll("[data-inf-copy-button]")].map((button) => ({
      block: button.parentElement?.id,
      word: button.getAttribute("data-inf-word"),
      first: button.parentElement?.firstElementChild === button,
    })),
  );
}

test("a press on a marked block's Copy puts its exact shown text on the clipboard as plain text", async () => {
  const heard = await mount();
  await expect.poll(copies).toEqual([
    { block: "email", word: "Copy", first: true },
    { block: "command", word: "Copy", first: true },
  ]);

  await commands.clickInFrame(FRAME, "#email > [data-inf-copy-button]", { x: 0.5, y: 0.5 });
  expect(await clipboard()).toEqual({ plain: EMAIL, html: "" });
  expect(
    await inFrame(() =>
      document.querySelector("#email > [data-inf-copy-button]")?.getAttribute("data-inf-word"),
    ),
  ).toBe("Copied");

  await commands.clickInFrame(FRAME, "#command > [data-inf-copy-button]", { x: 0.5, y: 0.5 });
  expect((await clipboard()).plain).toBe(COMMAND);
  // Copied reads Copy again a moment later.
  await expect
    .poll(
      () =>
        inFrame(() =>
          document.querySelector("#email > [data-inf-copy-button]")?.getAttribute("data-inf-word"),
        ),
      { timeout: 4000 },
    )
    .toBe("Copy");
  // Chromium's own copy held, so the frame asked the host for nothing.
  expect(heard.filter((message) => message.type === "copy")).toEqual([]);
});

test("Copy is a Tab stop, and Enter or Space on it copies", async () => {
  await mount();
  await expect.poll(copies).toHaveLength(2);
  await commands.clickInFrame(FRAME, "#plain", { x: 0.1, y: 0.5 });
  await inFrame(() => {
    // Back to the frame's start, so the first Tab reaches the first Copy.
    (document.activeElement as HTMLElement | null)?.blur();
    getSelection()?.removeAllRanges();
  });
  await userEvent.keyboard("{Tab}");
  expect(
    await inFrame(() => (document.activeElement as HTMLElement | null)?.parentElement?.id),
  ).toBe("email");
  await userEvent.keyboard("{Enter}");
  expect((await clipboard()).plain).toBe(EMAIL);

  await inFrame(() =>
    document.querySelector<HTMLElement>("#email > [data-inf-copy-button]")?.focus(),
  );
  await userEvent.keyboard("{Tab}");
  expect(
    await inFrame(() => (document.activeElement as HTMLElement | null)?.parentElement?.id),
  ).toBe("command");
  await userEvent.keyboard(" ");
  expect((await clipboard()).plain).toBe(COMMAND);
});

test("a finger's held press on Copy copies, as on a phone", async () => {
  await mount();
  await expect.poll(copies).toHaveLength(2);
  // The clipboard holds the other block first, so a hold that copied nothing cannot pass.
  await commands.clickInFrame(FRAME, "#email > [data-inf-copy-button]", { x: 0.5, y: 0.5 });
  expect((await clipboard()).plain).toBe(EMAIL);
  await commands.holdTouchInFrame(FRAME, "#command > [data-inf-copy-button]", 400);
  expect((await clipboard()).plain).toBe(COMMAND);
});

test("a card's own script cannot press Copy", async () => {
  const heard = await mount();
  await expect.poll(copies).toHaveLength(2);
  await commands.clickInFrame(FRAME, "#email > [data-inf-copy-button]", { x: 0.5, y: 0.5 });
  expect((await clipboard()).plain).toBe(EMAIL);

  await inFrame(() => (window as unknown as { pressByScript: () => void }).pressByScript());
  await inFrame(() => new Promise((done) => requestAnimationFrame(done)));
  expect((await clipboard()).plain).toBe(EMAIL);
  expect(
    await inFrame(() =>
      document.querySelector("#command > [data-inf-copy-button]")?.getAttribute("data-inf-word"),
    ),
  ).toBe("Copy");
  expect(heard.filter((message) => message.type === "copy")).toEqual([]);
});

// The approved plan names past cards: a past card's Copy still copies, since a
// copy sends nothing and so answers nothing.
test("a past card's Copy still copies", async () => {
  await mount(true);
  await expect.poll(copies).toHaveLength(2);
  await expect
    .poll(() =>
      inFrame(() =>
        [...document.querySelectorAll<HTMLButtonElement>("button")].map((button) => [
          button.hasAttribute("data-inf-copy-button") ? "copy" : "answer",
          button.disabled,
        ]),
      ),
    )
    .toEqual([
      ["copy", false],
      ["copy", false],
      ["answer", true],
    ]);
  await commands.clickInFrame(FRAME, "#email > [data-inf-copy-button]", { x: 0.5, y: 0.5 });
  expect((await clipboard()).plain).toBe(EMAIL);
  await commands.clickInFrame(FRAME, "#command > [data-inf-copy-button]", { x: 0.5, y: 0.5 });
  expect((await clipboard()).plain).toBe(COMMAND);
});

// Live authors also write an email as raw lines in a marked <div>, with no
// paragraphs: half the email cards in the card rule's live round did. Its lines
// are the text's own, so the block shows and copies each one.
const RAW_EMAIL =
  "Subject: Booking confirmation, Harbour Room\n\nDear Marta,\n\nThe details are:\n- Date: Friday 14 March\n  - Lunch: the vegetarian option\n\nKind regards,\n[Your name]";

test("a marked block of raw lines shows and copies every line, blank line and indent", async () => {
  await mount();
  await expect.poll(copies).toHaveLength(2);
  await commands.evaluateInFrame(
    FRAME,
    "((text) => { document.querySelector('#email').textContent = text; })",
    RAW_EMAIL,
  );
  await expect
    .poll(() => inFrame(() => !!document.querySelector("#email > [data-inf-copy-button]")))
    .toBe(true);
  // Shown: each of the text's ten lines, blank ones included, sits on a line of its own, where a
  // run-on block would fill one or two.
  const shown = await inFrame(() => {
    const block = document.querySelector<HTMLElement>("#email");
    const range = document.createRange();
    range.selectNodeContents(block?.lastChild as Node);
    return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
  });
  expect(shown).toBe(10);
  await commands.clickInFrame(FRAME, "#email > [data-inf-copy-button]", { x: 0.5, y: 0.5 });
  expect((await clipboard()).plain).toBe(RAW_EMAIL);
});

/**
 * The rule, from #501's ask for the exact block: a press on Copy puts on the clipboard exactly the
 * text the block shows - every line, blank line and indent, and nothing hidden - for any block of
 * text a card holds. Each case writes a generated block into the card, presses its Copy with the
 * mouse and reads the clipboard back; the expected text is worked out from the generated lines,
 * never read from the frame.
 */
const SEED = 501;
const CASES = 40;
const WORDS = [
  "Hi",
  "Dana,",
  "thanks",
  "for",
  "the",
  "booking",
  "npm",
  "run",
  "build",
  "&&",
  "<done>",
  "sudo",
  "rsync",
  "-a",
  "dist/",
  "Best,",
  "Sam",
  "80",
  "guests",
  "é",
  "日本",
];

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const escaped = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** One generated block: its markup and the text a person sees in it. */
type Block = { kind: "pre" | "raw" | "paragraphs"; html: string; shown: string };

function generated(next: () => number): Block {
  const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)] as T;
  const words = () => Array.from({ length: 1 + Math.floor(next() * 5) }, () => pick(WORDS));
  const hidden = () => (next() < 0.3 ? `<span hidden>${escaped(pick(WORDS))}</span>` : "");
  const shape = next();
  if (shape < 0.6) {
    // A command or a log in a <pre>, or an email typed as raw lines in a <div>: whitespace is kept
    // as written, so indents and blank lines are the text's own.
    const lines: { html: string; shown: string }[] = [];
    const count = 1 + Math.floor(next() * 7);
    for (let at = 0; at < count; at++) {
      const blank = at > 0 && at < count - 1 && next() < 0.25;
      if (blank) {
        lines.push({ html: "", shown: "" });
        continue;
      }
      const indent = at === 0 ? "" : pick(["", "", "  ", "    ", "\t"]);
      const text = words().join(" ");
      const bold = next() < 0.2;
      lines.push({
        html: `${indent}${bold ? `<b>${escaped(text)}</b>` : escaped(text)}${hidden()}`,
        shown: `${indent}${text}`,
      });
    }
    return {
      kind: shape < 0.35 ? "pre" : "raw",
      html: lines.map((line) => line.html).join("\n"),
      shown: lines.map((line) => line.shown).join("\n"),
    };
  }
  // An email: paragraphs a blank line apart, a <br> a line break.
  const paragraphs = Array.from({ length: 1 + Math.floor(next() * 4) }, () =>
    Array.from({ length: 1 + Math.floor(next() * 3) }, () => words().join(" ")),
  );
  return {
    kind: "paragraphs",
    html: paragraphs
      .map((lines) => `<p>${lines.map((line) => `${escaped(line)}${hidden()}`).join("<br>")}</p>`)
      // A newline between the tags, as authors write them, which a block of paragraphs never shows.
      .join("\n"),
    shown: paragraphs.map((lines) => lines.join("\n")).join("\n\n"),
  };
}

test("Copy gives back exactly the block's shown text, for any generated block", {
  timeout: 50_000,
}, async () => {
  await mount();
  await expect.poll(copies).toHaveLength(2);
  const next = random(SEED);
  for (let at = 0; at < CASES; at++) {
    const block = generated(next);
    // #email is a <div>, so a raw block written into it has no <pre> to keep its lines.
    const target = block.kind === "pre" ? "#command" : "#email";
    await commands.evaluateInFrame(
      FRAME,
      "(({ target, html }) => { document.querySelector(target).innerHTML = html; })",
      { target, html: block.html },
    );
    await expect
      .poll(() =>
        commands.evaluateInFrame(
          FRAME,
          "((target) => !!document.querySelector(target + ' > [data-inf-copy-button]'))",
          target,
        ),
      )
      .toBe(true);
    await commands.clickInFrame(FRAME, `${target} > [data-inf-copy-button]`, { x: 0.5, y: 0.5 });
    expect((await clipboard()).plain, `case ${at}: ${JSON.stringify(block.html)}`).toBe(
      block.shown,
    );
  }
});

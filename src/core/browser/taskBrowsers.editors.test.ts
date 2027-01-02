import { beforeAll, describe, expect, it } from "vitest";
import reading from "../../../tests/fixtures/editors/reading.json";
import { type FakePage, harness } from "../../../tests/helpers/taskBrowserStandIn";
import { hostNodes } from "../../../tests/helpers/typedNamesPage";
import type { BrowserNode } from "./outline";

/**
 * Whatever a person can type in on a page has a line of its own with a ref, so
 * a crewmate can fill it (docs/task-browser.md, "What a crewmate reads").
 * INF-24855: Microsoft Q&A's comment box, an editable part with no role, had
 * none. Every way a crewmate reads or fills one, over the host's reading of a
 * page recorded from the built-in engine. That no other kind of editor in no
 * other place goes without is tests/e2e/task-browser-editors.spec.ts's, on the
 * engine itself.
 */

/** What the page's editors and fields hold, none of it typed by the crewmate. */
const HELD = [
  "Spring",
  "Ship on",
  "Thursday",
  "Harbor crane",
  "Sam Rivera",
  "Call the printer",
  "Lisbon",
];

let nodes: BrowserNode[];
let framed: BrowserNode[];
let unsnapped: BrowserNode[];
beforeAll(async () => {
  [nodes, framed, unsnapped] = await Promise.all([
    hostNodes(reading),
    hostNodes(reading, { framed: true }),
    hostNodes(reading, { snapshot: false }),
  ]);
});

/** The page in a task's browser, with `handBack` once the captain held it and handed it back. */
async function opened({ handBack = false, shown = nodes } = {}) {
  const h = harness();
  const browser = h.browsers.forTask("t1");
  await browser.navigate({ url: "https://forum.example/" });
  const page = h.pages[0] as FakePage;
  const handle = { session: h.browsers.session, generation: 1 };
  if (handBack) await h.browsers.takeControl("t1", handle);
  page.nodeList = shown;
  for (const { target } of shown) {
    if (target !== undefined) page.boxes.set(target, { x: 10, y: 10, width: 60, height: 30 });
  }
  if (handBack) await h.browsers.returnControl("t1", handle);
  const read = async () => outlineOf((await browser.inspect({ full: true })).text);
  return { browser, page, read };
}

/** The outline's own lines, each ref read as `[ref]`. */
const outlineOf = (text: string): string[] => {
  const lines = text.split("\n");
  return lines
    .slice(lines.findIndex((line) => line.trim().startsWith("editable text")))
    .filter((line) => !line.startsWith("What reads (value hidden)"))
    .map((line) => line.replace(/\[g\d+:e\d+\]/, "[ref]"));
};

const refOf = (text: string, line: string): string =>
  text.slice(text.indexOf(`${line} [`)).match(/\[(g\d+:e\d+)\]/)?.[1] as string;

/** The page once the text in one of its editors is `text`, as the engine reads a paragraph typed there. */
const holding = (shown: BrowserNode[], target: number, text: string): BrowserNode[] => {
  const editor = shown.find((node) => node.target === target) as BrowserNode;
  const piece = { id: `typed-${target}`, role: "StaticText", name: text, ignored: false };
  return [
    ...shown.map((node) =>
      node === editor ? { ...node, value: text, childIds: [piece.id] } : node,
    ),
    { ...piece, childIds: [], target: 9_000 + target, properties: { editable: "richtext" } },
  ];
};

describe('what a person can type in (docs/task-browser.md, "What a crewmate reads")', () => {
  it("has a line of its own with a ref, whatever its role and whatever holds it", async () => {
    const { read } = await opened();
    expect(await read()).toEqual([
      "editable text [ref] (heading, level 1)",
      '  text "Release checklist"',
      "tablist",
      '  tab "Draft Spring" [ref]',
      '    textbox "Rename" [ref]: "Spring"',
      'editable text "Page" [ref]',
      '  text "Ship on"',
      '  link "Thursday" [ref] → /calendar',
      // The card in the page's body cannot be written in, but its caption can.
      '  text "Caption"',
      "  editable text [ref]",
      '    text "Harbor crane"',
      '  button "Expand" [ref]',
      "table",
      "  row",
      '    text "Owner"',
      "    editable text [ref]",
      '      text "Sam Rivera"',
      "list",
      "  editable text [ref] (listitem)",
      '    text "Call the printer"',
      'combobox "City" [ref] (collapsed)',
      '  textbox [ref]: "Lisbon"',
      'heading "Reply" (level 2)',
      'editable text "Reply" [ref]',
      'text "Comment"',
      // Empty, with the hint its style sheet draws.
      "editable text [ref]",
      '  text "Write a comment"',
      'button "Post" [ref]',
      'text "Archived on 3 March"',
    ]);
  });

  it("keeps that line and its ref once the captain hands the page back, and none of its text", async () => {
    const { browser, read } = await opened({ handBack: true });
    expect(await read()).toEqual([
      "editable text [ref] (value hidden) (heading, level 1)",
      "tablist",
      '  tab "Draft (value hidden)" [ref]',
      '    textbox "Rename" [ref] (value hidden)',
      'editable text "Page" [ref] (value hidden)',
      "  editable text [ref] (value hidden)",
      "table",
      "  row",
      '    text "Owner"',
      "    editable text [ref] (value hidden)",
      "list",
      "  editable text [ref] (value hidden) (listitem)",
      'combobox "City" [ref] (value hidden) (collapsed)',
      "  textbox [ref] (value hidden)",
      'heading "Reply" (level 2)',
      // Nothing is typed in these two, so nothing is hidden: the second reads its hint.
      'editable text "Reply" [ref]',
      'text "Comment"',
      "editable text [ref]",
      '  text "Write a comment"',
      'button "Post" [ref]',
      'text "Archived on 3 March"',
    ]);
    const full = (await browser.inspect({ full: true })).text;
    for (const held of HELD) expect(full).not.toContain(held);
  });

  it("reads the same in another site's frame and while the engine gives no page snapshot", async () => {
    for (const handBack of [false, true]) {
      const page = await (await opened({ handBack })).read();
      const alone = await (await opened({ handBack, shown: unsnapped })).read();
      expect(alone).toEqual(page);
      const inFrame = await (await opened({ handBack, shown: framed })).read();
      expect(inFrame.map((line) => line.trim())).toEqual(page.map((line) => line.trim()));
    }
  });

  it("is filled by its ref, and reads back only while it holds just what the crewmate put there", async () => {
    const { browser, page, read } = await opened({ handBack: true });
    const reply = nodes.find((node) => node.role === "generic" && node.name === "Reply");
    const target = reply?.target as number;
    const ref = refOf((await browser.inspect({ full: true })).text, 'editable text "Reply"');
    const text = `First line\n${"Then the rest of a long answer. ".repeat(90)}`;
    await browser.act({ action: "fill", fields: [{ ref, text }] });
    expect(page.effects.filter((effect) => /^(focus|insert)/.test(effect))).toEqual([
      `focus ${target} select-all`,
      `insert ${text}`,
    ]);
    // An editor spaces its paragraphs its own way.
    page.nodeList = holding(nodes, target, text.replace("\n", "\n\n"));
    expect(await read()).toContain('editable text "Reply" [ref]');
    expect((await browser.inspect({ ref })).text).toContain("First line\n\nThen the rest");
    // The captain's own words, past where a line is cut.
    page.nodeList = holding(nodes, target, `${text} 4111 0000 TYPED`);
    expect(await read()).toContain('editable text "Reply" [ref] (value hidden)');
    expect((await browser.inspect({ ref })).text).not.toContain("First line");
  });

  it("reads by the ref of a line in it just what the outline reads there", async () => {
    const { browser, page } = await opened({ handBack: true });
    const target = nodes.find((node) => node.editor && node.name === "Reply")?.target as number;
    const ref = refOf((await browser.inspect({ full: true })).text, 'editable text "Reply"');
    // What is said of the line itself, without the outline shown around it.
    const byRef = async (each: string) =>
      (await browser.inspect({ ref: each })).text.split("\noutline:")[0];
    expect(await byRef(ref)).not.toContain("(value hidden)");
    const text = "A long answer in one paragraph. ".repeat(90).trim();
    await browser.act({ action: "fill", fields: [{ ref, text }] });
    page.nodeList = holding(nodes, target, text);
    const outline = (await browser.inspect({ full: true })).text;
    const cut = outline.match(/ {2}text "A long answer.*\[(g\d+:e\d+)\]/)?.[1] as string;
    expect(await byRef(cut)).toContain(text);
    page.nodeList = holding(nodes, target, `${text} 4111 0000 TYPED`);
    expect(await byRef(cut)).toContain("(value hidden)");
    expect(await byRef(cut)).not.toContain("4111");
  });

  // Intent: text typed at the cursor joins what stands there, and an image, such as an emoji, is in no editor's text.
  it("is typed in at its cursor, and reads back only where nothing but that stood there", async () => {
    for (const left of ["nothing", "an image"]) {
      const { browser, page, read } = await opened({ handBack: true });
      const target = nodes.find((node) => node.editor && node.name === "Reply")?.target as number;
      const ref = refOf((await browser.inspect({ full: true })).text, 'editable text "Reply"');
      const image = { id: "emoji", role: "image", name: "Sam waving", ignored: false };
      const holds = (shown: BrowserNode[]): BrowserNode[] =>
        left === "nothing"
          ? shown
          : [
              ...shown.map((node) =>
                node.target === target ? { ...node, childIds: [image.id, ...node.childIds] } : node,
              ),
              { ...image, childIds: [], target: 8_000, properties: {} },
            ];
      page.nodeList = holds(nodes);
      const typed = await browser.act({ action: "type", ref, text: "On it", at: "cursor" });
      expect(typed.text).toContain('Typed at the cursor of editable text "Reply"');
      expect(page.effects).toContain(`type ${target} On it`);
      page.nodeList = holds(holding(nodes, target, "On it"));
      const hidden = 'editable text "Reply" [ref] (value hidden)';
      expect((await read()).includes(hidden)).toBe(left === "an image");
      expect((await browser.inspect({ full: true })).text).not.toContain("Sam waving");
    }
  });

  it("answers for itself alone when it holds another one", async () => {
    const { browser, page, read } = await opened({ handBack: true });
    const caption = nodes.find((node) => node.editor && node.value === "Harbor crane");
    const body = nodes.find((node) => node.editor && node.name === "Page") as BrowserNode;
    const outline = (await browser.inspect({ full: true })).text;
    const [outer, inner] = [...outline.matchAll(/editable text (?:"Page" )?\[(g\d+:e\d+)\]/g)]
      .slice(1, 3)
      .map((match) => match[1] as string);
    const target = caption?.target as number;
    await browser.act({ action: "fill", fields: [{ ref: inner as string, text: "Pier at dawn" }] });
    const filled = holding(nodes, target, "Pier at dawn");
    page.nodeList = filled;
    const lines = await read();
    const at = lines.indexOf('editable text "Page" [ref] (value hidden)');
    expect(lines.slice(at + 1, at + 3)).toEqual([
      "  editable text [ref]",
      '    text "Pier at dawn"',
    ]);
    // Once the body holds the caption alone, there is nothing of the captain's in it.
    const alone = filled.map((node) =>
      node.id === body.id
        ? { ...node, value: "Pier at dawn", childIds: [caption?.id as string] }
        : node,
    );
    page.nodeList = alone;
    expect(await read()).toContain('editable text "Page" [ref]');
    // The captain's caption never reads through the body that holds it.
    page.nodeList = holding(alone, target, "4111 0000 TYPED").map((node) =>
      node.id === body.id ? { ...node, value: "4111 0000 TYPED" } : node,
    );
    expect((await browser.inspect({ ref: outer as string })).text).not.toContain("4111");
    expect((await browser.inspect({ full: true })).text).not.toContain("4111");
  });

  it("is named as what keeps a picture from being taken while it holds the captain's text", async () => {
    const { browser, page } = await opened({ handBack: true });
    const shot = await browser.capture({ reason: "show the page" });
    expect(shot.text).toMatch(/theirs - .*editable text "Page" \[g\d+:e\d+\]/);
    expect(page.effects).not.toContain("capture");
  });
});

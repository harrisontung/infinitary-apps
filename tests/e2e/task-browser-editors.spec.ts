import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import type { TaskBrowsers } from "../../src/core/browser/taskBrowsers";
import { scratchDir } from "../helpers/scratchDirs";
import { browserProbe } from "./browserProbe";
import {
  type EditorOnPage,
  type EditorPlace,
  editorPlaces,
  framedEditor,
  pageOfEditors,
  READ_PAGE,
} from "./editorPlaces";
import { launchApp } from "./launch";
import { closeSite, onPage } from "./taskBrowser";

/**
 * Whatever a person can type in on a page has a line of its own with a ref in
 * the outline, and filling that ref puts the text there
 * (docs/task-browser.md, "What a crewmate reads"), for every pairing of a way
 * a page lets a person type and a place it puts that in (`editorPlaces`).
 * INF-24855: Microsoft Q&A's comment box, an editable part with no role, had
 * none. The engine says what takes typing and builds its accessibility tree by
 * rules of its own, a new version's included, so the engine answers every
 * pairing here; what each line reads is `taskBrowsers.editors.test.ts`'s,
 * over a recorded page.
 */

/** Pairs one page shows, so no one read of it is long. */
const ON_A_PAGE = 120;
/** The most fields one fill takes. */
const IN_A_FILL = 50;

/** A line of the outline that a person could type into, for one of the page's pairs. */
const TYPED_IN =
  /^ *(?:editable text|textbox|searchbox|spinbutton|combobox) "Box (\d+)" \[(g\d+:e\d+)\]/gm;

type Probe = { browsers: TaskBrowsers };
type Round = { read: string; filled: EditorOnPage[]; readBack: string };

test("whatever takes typing has a ref that fills it, before the captain holds the page and once they hand it back", async ({
  browserName,
}, info) => {
  void browserName;
  test.setTimeout(240_000);
  const dir = scratchDir("infinitary-editors-");
  const bundle = await browserProbe(dir);
  const all = editorPlaces();
  const pages = Array.from({ length: Math.ceil(all.length / ON_A_PAGE) }, (_, page) =>
    all.slice(page * ON_A_PAGE, (page + 1) * ON_A_PAGE),
  );
  const site = createServer((request, response) => {
    const url = request.url ?? "";
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(
      url.startsWith("/framed")
        ? framedEditor(url)
        : pageOfEditors(pages[Number(url.slice(1))] ?? [], elsewhere),
    );
  });
  await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
  const { port } = site.address() as AddressInfo;
  const siteUrl = `http://127.0.0.1:${port}/`;
  const elsewhere = `http://localhost:${port}/framed`;
  const launched = await launchApp();

  await launched.app.evaluate(
    ({ app }, input) => {
      const { createRequire } = process.getBuiltinModule("node:module");
      const require = createRequire(`${app.getAppPath()}/package.json`);
      const { TaskBrowsers, createTaskBrowserHost } = require(input.bundle);
      (globalThis as typeof globalThis & { __editorsProbe: Probe }).__editorsProbe = {
        browsers: new TaskBrowsers({
          host: createTaskBrowserHost(),
          evidenceDir: () => input.dir,
        }),
      };
    },
    { bundle, dir },
  );

  type Step =
    | { open: string[] }
    | { fill: { ref: string; text: string }[] }
    | { does: "read" | "hand back" | "close" };
  /** One step in a page's browser, and what its crewmate reads after it. */
  const take = (page: number, step: Step): Promise<string> =>
    launched.app.evaluate(
      async (_electron, { task, step }) => {
        const { browsers } = (globalThis as typeof globalThis & { __editorsProbe: Probe })
          .__editorsProbe;
        const crewmate = browsers.forTask(task);
        if ("open" in step) for (const url of step.open) await crewmate.navigate({ url });
        else if ("fill" in step) await crewmate.act({ action: "fill", fields: step.fill });
        else if (step.does === "close") return (await crewmate.close()).text;
        else if (step.does === "hand back") {
          const handle = { session: browsers.session, generation: 1 };
          await browsers.takeControl(task, handle);
          const returned = await browsers.returnControl(task, handle);
          if (!returned.ok) throw new Error("The page was not handed back.");
        }
        return (await crewmate.inspect({ full: true })).text;
      },
      { task: `editors-${page}`, step },
    );

  /** One page read, filled by each ref it gives and read again, in two rounds with a handback between. */
  const fillByRefs = async (
    page: number,
    typed: readonly (readonly [at: number, text: string])[][],
  ) => {
    const url = `${siteUrl}${page}`;
    const editors = () => onPage(launched.app, url, READ_PAGE) as Promise<EditorOnPage[]>;
    // A page reaches another server on this computer only once the crewmate opened it.
    let read = await take(page, { open: [`${elsewhere}?`, url] });
    // The app opens the built-in engine where Chrome does not start, which a Chrome trial must not pass for Chrome.
    const builtIn = await launched.app.evaluate(
      ({ webContents }, shown) =>
        webContents.getAllWebContents().some((each) => each.getURL() === shown),
      url,
    );
    expect(builtIn).toBe(process.env.INFINITARY_TASK_BROWSER_ENGINE !== "chrome");
    const found = await editors();
    const rounds: Round[] = [];
    for (const texts of typed) {
      if (rounds.length > 0) read = await take(page, { does: "hand back" });
      const refs = new Map(
        [...read.matchAll(TYPED_IN)].map((match) => [Number(match[1]), match[2]]),
      );
      const fields = texts.flatMap(([at, text]) => {
        const ref = refs.get(at);
        return ref ? [{ ref, text }] : [];
      });
      for (let from = 0; from < fields.length; from += IN_A_FILL)
        await take(page, { fill: fields.slice(from, from + IN_A_FILL) });
      rounds.push({
        read,
        filled: await editors(),
        readBack: await take(page, { does: "read" }),
      });
    }
    await take(page, { does: "close" });
    return { found, rounds };
  };

  const wrong: string[] = [];
  const untyped = new Set<string>();
  const say = ({ kind, place, held }: EditorPlace, what: string) =>
    wrong.push(`${kind} in ${place}, ${held ? "filled" : "empty"}: ${what}`);
  try {
    for (const [page, pairs] of pages.entries()) {
      // No text here is part of another, or of what a page holds at first.
      const typed = [70_000, 80_000].map((from) =>
        pairs.map(({ at }) => [at, `${from + at}`] as const),
      );
      const { found, rounds } = await fillByRefs(page, typed);
      expect(found).toHaveLength(pairs.length);
      const takes = new Map(found.map(({ at, takesTyping }) => [at, takesTyping]));
      for (const [round, { read, filled, readBack }] of rounds.entries()) {
        const when = round === 0 ? "before" : "handed back";
        writeFileSync(info.outputPath(`${page}-${when}.txt`), read);
        const text = new Map(filled.map((each) => [each.at, each.text]));
        const lines = [...read.matchAll(TYPED_IN)].map((match) => Number(match[1]));
        for (const pair of pairs) {
          const { at, held } = pair;
          const own = lines.filter((line) => line === at).length;
          // The captain may have typed any text a handed-back page holds; a password never reads.
          const others = [held, `${70_000 + at}`].filter(Boolean);
          if (round > 0 && others.some((other) => read.includes(other)))
            say(pair, `${when}, its text reads out`);
          if (!takes.get(at) && own === 0) {
            untyped.add(`${pair.kind} in ${pair.place}`);
            continue;
          }
          const wanted = `${(round === 0 ? 70_000 : 80_000) + at}`;
          if (own !== 1) say(pair, `${when}, ${own} lines with a ref`);
          if (text.get(at) !== wanted) say(pair, `${when}, filled reads ${text.get(at)}`);
          if (pair.kind !== "a password input" && !readBack.includes(wanted))
            say(pair, `${when}, the text just filled does not read back`);
        }
      }
    }
  } finally {
    await launched.close();
    await closeSite(site);
  }
  expect(wrong).toEqual([]);
  // Part of an editor is written in through the editor, unless it is a field of its own by its role.
  expect([...untyped].filter((pair) => !pair.endsWith("in an editor"))).toEqual([]);
});

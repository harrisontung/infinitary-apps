import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CrewmateBrowser, TaskBrowsers } from "../../src/core/browser/taskBrowsers";
import { importMetaOf } from "../helpers/cjsBundle";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { closeSite, onPage, pageSays } from "./taskBrowser";

/**
 * Filling a code editor (docs/task-browser.md, "A code editor"), from the
 * report that `fill` and `fillform` put new text beside the old body of a
 * Monaco editor, or left the body when clearing it, and said both worked
 * (GitHub issue 2575).
 */

const ORIGINAL = "<h1>Original body</h1>\n\n<p>Original footer</p>";
const REPLACEMENT =
  '<table>\n  <tr>\n    <td>{{ .Token }}</td>\n  </tr>\n</table>\n<script>\nif (a) {\n  b(["c"]);\n}\n</script>';
const SUBJECT = "Original subject";

/**
 * An email template page whose body editor takes input as Monaco 0.52.2 and
 * 0.58.0 were each seen to: the text lives in a model, never in the element
 * that takes the input; the page's own select-all key selects the model;
 * typing arrives a character at a time, closing brackets and indenting
 * lines; a paste goes in as it is; and a copy with nothing selected takes
 * the caret's line. Monaco itself unpacks to 98 MB, too much for a
 * dependency only this journey would use.
 *
 * `?context` takes input through an EditContext on an element of no width,
 * as 0.58.0 does, in place of a hidden textarea. `?locked` is a read-only
 * editor, `?own-key` a page that keeps the select-all key for itself, and
 * `?tidies` one that rewrites what was entered in its next frame.
 */
const SITE = `<!doctype html><title>Email template</title>
<style>body{font:18px sans-serif;padding:20px}.monaco-editor{position:relative;width:600px;height:200px;border:1px solid}.view-lines{white-space:pre}
.inputarea,.native-edit-context{position:absolute;top:0;left:0;height:18px;padding:0;border:0;outline:0;resize:none;overflow:hidden}.inputarea{width:1px}.native-edit-context{width:0}</style>
<label>Subject <input id="subject" value="${SUBJECT}"></label>
<div class="monaco-editor"><div class="view-lines" aria-hidden="true"></div></div>
<script>
const on = (name) => new URLSearchParams(location.search).has(name);
const page = { body: ${JSON.stringify(ORIGINAL)}, enters: 0, clipboard: 0 };
let from = page.body.indexOf('\\n') + 1, to = from;
const draw = () => { document.querySelector('.view-lines').textContent = page.body; };
const put = (text) => {
  if (on('locked')) return;
  page.body = page.body.slice(0, from) + text + page.body.slice(to);
  from = to = from + text.length;
  draw();
  if (on('tidies')) requestAnimationFrame(() => { page.body = page.body.replaceAll('  ', ' '); from = to = page.body.length; draw(); });
};
const CLOSERS = { '(': ')', '[': ']', '{': '}', '"': '"' };
const type = (character) => {
  if (Object.values(CLOSERS).includes(character) && page.body[to] === character) { from = to = to + 1; return; }
  const line = page.body.slice(page.body.lastIndexOf('\\n', from - 1) + 1, from);
  put(character === '\\n' ? character + line.match(/^ */)[0] : character);
  if (CLOSERS[character] && !on('locked')) { put(CLOSERS[character]); from = to = to - 1; }
};
const input = document.createElement(on('context') ? 'div' : 'textarea');
input.className = on('context') ? 'native-edit-context' : 'inputarea';
input.setAttribute('role', 'textbox');
input.setAttribute('aria-label', 'Body');
document.querySelector('.monaco-editor').append(input);
if (on('context')) {
  input.tabIndex = 0;
  input.editContext = new EditContext();
  input.editContext.addEventListener('textupdate', (event) => { for (const character of event.text) type(character); });
} else {
  input.addEventListener('input', () => { const text = input.value; input.value = ''; for (const character of text) type(character); });
}
input.addEventListener('keydown', (event) => {
  if (event.key === 'a' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); if (!on('own-key')) { from = 0; to = page.body.length; } }
  if (event.key === 'Backspace') { event.preventDefault(); if (from === to && from > 0) from -= 1; put(''); }
  if (event.key === 'ArrowRight') { event.preventDefault(); from = to; }
  if (event.key === 'Enter') { event.preventDefault(); page.enters += 1; }
});
input.addEventListener('paste', (event) => { event.preventDefault(); page.clipboard += event.isTrusted; put(event.clipboardData.getData('text/plain')); });
input.addEventListener('copy', (event) => {
  event.preventDefault();
  page.clipboard += event.isTrusted;
  const start = page.body.lastIndexOf('\\n', from - 1) + 1;
  const line = page.body.slice(start).split('\\n')[0] + '\\n';
  event.clipboardData.setData('text/plain', from === to ? line : page.body.slice(from, to));
});
draw();
</script>`;

// This journey drives the real core delegate and Electron host inside the
// hermetic launcher; the small bundle is test-only, as in
// task-browser-actions.spec.ts.
test("a crewmate replaces and clears a code editor whole, and hears when it could not", async ({
  browserName,
}, info) => {
  void browserName;
  test.setTimeout(120_000);
  const dir = scratchDir("infinitary-browser-code-editor-");
  const require = createRequire(import.meta.url);
  const fromVite = createRequire(require.resolve("vite"));
  const { build } = fromVite("esbuild") as { build: (options: unknown) => Promise<unknown> };
  const bundle = join(dir, "probe.cjs");
  await build({
    stdin: {
      contents: `export { TaskBrowsers } from './src/core/browser/taskBrowsers'; export { createTaskBrowserHost } from './src/main/host/taskBrowser';`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    define: importMetaOf(bundle),
    external: ["electron"],
    tsconfig: "tsconfig.node.json",
    outfile: bundle,
  });
  const server = createServer((_req, res) => {
    res.setHeader("content-type", "text/html");
    res.end(SITE);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no site address");
  const url = `http://127.0.0.1:${address.port}/`;
  const launched = await launchApp();
  const transcript: string[] = [];
  try {
    await launched.app.evaluate(
      async ({ app }, input) => {
        const { createRequire } = process.getBuiltinModule("node:module");
        const require = createRequire(`${app.getAppPath()}/package.json`);
        const { TaskBrowsers, createTaskBrowserHost } = require(input.bundle);
        (globalThis as typeof globalThis & { __editorProbe: TaskBrowsers }).__editorProbe =
          new TaskBrowsers({ host: createTaskBrowserHost(), evidenceDir: () => input.dir });
      },
      { bundle, dir },
    );
    type Answer = { text: string; refused?: string };
    const call = async (method: keyof CrewmateBrowser, input: unknown = {}) => {
      const result = await launched.app.evaluate(
        async (_electron, args) => {
          const probe = (globalThis as typeof globalThis & { __editorProbe: TaskBrowsers })
            .__editorProbe;
          const driver = probe.forTask("editor");
          const invoke = driver[args.method] as (input: unknown) => Promise<Answer>;
          return invoke(args.input);
        },
        { method, input },
      );
      transcript.push(`${method} ${JSON.stringify(input)}\n${result.text}`);
      return result;
    };
    /** Opens a fresh draft, and answers how to name its fields. */
    const draft = async (query: string) => {
      const outline = (await call("navigate", { url: `${url}?${query}` })).text;
      return (name: string) => {
        const found = outline
          .split("\n")
          .find((line) => line.includes(`"${name}"`))
          ?.match(/\[(g\d+:e\d+)\]/)?.[1];
        if (!found) throw new Error(`No ref for ${name}: ${outline}`);
        return found;
      };
    };
    const page = async () =>
      (await onPage(launched.app, url, "page")) as {
        body: string;
        enters: number;
        clipboard: number;
      };

    for (const input of ["textarea", "context"]) {
      const ref = await draft(input);
      for (const text of [REPLACEMENT, "", "One line", ""]) {
        const entered = await call("act", { action: "set", ref: ref("Body"), text });
        expect(entered.refused, entered.text).toBeUndefined();
        expect((await page()).body).toBe(text);
      }
      const again = await draft(input);
      for (const text of [REPLACEMENT, ""]) {
        const filled = await call("act", {
          action: "fill",
          fields: [{ ref: again("Body"), text }],
        });
        expect(filled.refused, filled.text).toBeUndefined();
        expect((await page()).body).toBe(text);
      }
      expect(await pageSays(launched.app, url, "subject", "value")).toBe(SUBJECT);
      // An event the browser itself ran a copy or paste for would be the person's clipboard.
      expect((await page()).clipboard).toBe(0);
    }

    const locked = await draft("locked");
    for (const text of [REPLACEMENT, ""]) {
      const refused = await call("act", { action: "set", ref: locked("Body"), text, submit: true });
      expect(refused.refused).toBe("refused");
      expect(refused.text).toContain('Could not confirm the text in textbox "Body"');
    }
    const stopped = await call("act", {
      action: "fill",
      fields: [
        { ref: locked("Body"), text: REPLACEMENT },
        { ref: locked("Subject"), text: "New subject" },
      ],
    });
    expect(stopped.refused).toBe("refused");
    expect(stopped.text).toContain("Stopped after filling 0 of 2 fields");
    expect(await page()).toMatchObject({ body: ORIGINAL, enters: 0 });
    expect(await pageSays(launched.app, url, "subject", "value")).toBe(SUBJECT);

    // The caret starts on the body's blank line, so a copy with nothing
    // selected reads as an empty body, or as a lone line break. What was
    // entered stays there, beside the old text: the text itself, or the
    // host's two lines of 0 when that was empty or a single line.
    for (const [text, left] of [
      [REPLACEMENT, REPLACEMENT],
      ["", "0\n0"],
      ["\n", "0\n0"],
    ]) {
      const kept = await draft("own-key");
      const refused = await call("act", { action: "set", ref: kept("Body"), text });
      expect(refused.refused, refused.text).toBe("refused");
      expect((await page()).body).toBe(`<h1>Original body</h1>\n${left}\n<p>Original footer</p>`);
    }

    const tidies = await draft("tidies");
    const changed = await call("act", {
      action: "set",
      ref: tidies("Body"),
      text: REPLACEMENT,
    });
    expect(changed.refused, JSON.stringify((await page()).body)).toBe("refused");
    await call("close");
  } finally {
    writeFileSync(info.outputPath("code-editor-transcript.txt"), transcript.join("\n\n"));
    await launched.app.evaluate(() =>
      (globalThis as typeof globalThis & { __editorProbe: TaskBrowsers }).__editorProbe.closeAll(),
    );
    await launched.close();
    await closeSite(server);
  }
});

import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { build } from "vite";
import { expect, test } from "vitest";
import { asciiSourcePlugin } from "../scripts/ascii-source.ts";
import { scratchDir } from "./helpers/scratchDirs.ts";

/**
 * Every script the main, preload and page builds write holds no letter past
 * ASCII, and the build refuses one that does (docs/architecture.md,
 * "Loading the main code"): Node holds an ES module's source at two bytes a
 * letter once one letter is past ASCII, Latin-1 ones included. The preload
 * and page builds broke the rule on main: Vite's last pass printed every
 * chunk again in UTF-8, undoing the escapes. Each fixture builds through Vite with a target other than
 * `esnext`, as electron-vite gives every Electron build, since only then does
 * that last pass run.
 */

const PAST_ASCII = /[\u{80}-\u{10ffff}]/u;

function scripts(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) =>
    /\.[cm]?js$/.test(name),
  );
}

function write(dir: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

test("a preload script stays ASCII through Vite's last pass and keeps its words", async () => {
  const dir = realpathSync(scratchDir("ascii-preload-"));
  write(dir, {
    "index.ts": [
      "// The bridge's labels » as the window shows them.",
      "export const label = 'Größe → 設定';",
      "export const step = (n: number) => `Schritt ${n} → ${n + 1}`;",
      "",
    ].join("\n"),
  });
  const outDir = join(dir, "out");
  await build({
    configFile: false,
    logLevel: "silent",
    root: dir,
    plugins: [asciiSourcePlugin()],
    build: {
      outDir,
      target: "node22.20",
      minify: false,
      rollupOptions: {
        input: join(dir, "index.ts"),
        // Kept so the test can read the script's words.
        preserveEntrySignatures: "exports-only",
        output: { format: "cjs", entryFileNames: "[name].cjs" },
      },
    },
  });

  expect(scripts(outDir)).toEqual(["index.cjs"]);
  const text = readFileSync(join(outDir, "index.cjs"), "utf8");
  expect(text).not.toMatch(PAST_ASCII);
  const preload = createRequire(import.meta.url)(join(outDir, "index.cjs")) as {
    label: string;
    step: (n: number) => string;
  };
  expect(preload.label).toBe("Größe → 設定");
  expect(preload.step(2)).toBe("Schritt 2 → 3");
});

test("a page's chunks, workers and worklets stay ASCII through Vite's last pass and keep their words", async () => {
  const dir = realpathSync(scratchDir("ascii-page-"));
  write(dir, {
    "entry.ts": [
      'import workletUrl from "./capture.worklet.js?url";',
      "",
      "// One catalog's words → the language the window speaks.",
      "export const words = { next: 'Weiter →', settings: '設定', wave: '👋' };",
      "export const arrows = /^→+$/u;",
      "export const worklet = workletUrl;",
      "export function startCounting(): Worker {",
      '  return new Worker(new URL("./count.worker.ts", import.meta.url), { type: "module" });',
      "}",
      "",
    ].join("\n"),
    "count.worker.ts": "self.postMessage('Gezählt → 3');\n",
    "capture.worklet.js": "globalThis.captureLabel = 'Aufnahme läuft →';\n",
  });
  const outDir = join(dir, "out");
  await build({
    configFile: false,
    logLevel: "silent",
    root: dir,
    base: "./",
    plugins: [asciiSourcePlugin()],
    worker: { format: "es" },
    build: {
      outDir,
      target: "chrome142",
      minify: false,
      assetsInlineLimit: 0,
      rollupOptions: {
        input: join(dir, "entry.ts"),
        // Kept so the test can read the entry's words.
        preserveEntrySignatures: "exports-only",
      },
    },
  });

  const built = scripts(outDir);
  expect(built.filter((name) => /capture\.worklet/.test(name))).toHaveLength(1);
  expect(built.filter((name) => /count\.worker/.test(name))).toHaveLength(1);
  for (const name of built) {
    expect(readFileSync(join(outDir, name), "utf8"), name).not.toMatch(PAST_ASCII);
  }

  const entry = built.find((name) => /entry/.test(name)) ?? "";
  const page = (await import(pathToFileURL(join(outDir, entry)).href)) as {
    words: Record<string, string>;
    arrows: RegExp;
    worklet: string;
  };
  expect(page.words).toEqual({ next: "Weiter →", settings: "設定", wave: "👋" });
  expect(page.arrows.test("→→")).toBe(true);

  const worklet: { captureLabel?: string } = {};
  runInNewContext(readFileSync(new URL(page.worklet), "utf8"), worklet);
  expect(worklet.captureLabel).toBe("Aufnahme läuft →");

  const posted: unknown[] = [];
  const worker = built.find((name) => /count\.worker/.test(name)) ?? "";
  runInNewContext(readFileSync(join(outDir, worker), "utf8"), {
    self: { postMessage: (message: unknown) => posted.push(message) },
  });
  expect(posted).toEqual(["Gezählt → 3"]);
});

test("the build refuses a written script that still holds a letter past ASCII, naming it", async () => {
  const dir = realpathSync(scratchDir("ascii-refuse-"));
  write(dir, {
    "entry.ts": "export const ready = 'bereit';\n",
    // The public folder is copied as it is, past every plugin's escape.
    "public/legacy.js": "window.legacyLabel = 'Fertig';\nwindow.legacyRange = '± 2';\n",
  });
  const outDir = join(dir, "out");
  const building = build({
    configFile: false,
    logLevel: "silent",
    root: dir,
    plugins: [asciiSourcePlugin()],
    build: {
      outDir,
      target: "chrome142",
      minify: false,
      rollupOptions: { input: join(dir, "entry.ts") },
    },
  });

  await expect(building).rejects.toThrow(/legacy\.js: "±" \(U\+00B1\) on line 2/);
});

test("a chunk the build keeps holds its letters, and the refusal passes it alone", async () => {
  const dir = realpathSync(scratchDir("ascii-keep-"));
  write(dir, {
    "entry.ts": [
      "export const label = 'Größe';",
      "export const load = () => import('./words.ts');",
      "",
    ].join("\n"),
    "words.ts": "export const words = '設定 → Größe';\n",
    "public/legacy.js": "window.legacyRange = '± 2';\n",
  });
  const outDir = join(dir, "out");
  const building = build({
    configFile: false,
    logLevel: "silent",
    root: dir,
    plugins: [
      asciiSourcePlugin({ keep: (chunk) => chunk.moduleIds.some((id) => id.endsWith("words.ts")) }),
    ],
    build: {
      outDir,
      target: "chrome142",
      minify: false,
      rollupOptions: { input: join(dir, "entry.ts"), preserveEntrySignatures: "exports-only" },
    },
  });

  // The copied file is refused; the kept chunk is not named.
  const refused = await building.then(
    () => "",
    (error: Error) => error.message,
  );
  expect(refused).toMatch(/legacy\.js: "±" \(U\+00B1\)/);
  expect(refused).not.toMatch(/words/);
  const built = scripts(outDir).filter((name) => !name.includes("legacy"));
  const kept = built.filter((name) => /words/.test(name));
  expect(kept).toHaveLength(1);
  expect(readFileSync(join(outDir, kept[0] ?? ""), "utf8")).toContain("設定 → Größe");
  for (const name of built.filter((name) => !/words/.test(name))) {
    expect(readFileSync(join(outDir, name), "utf8"), name).not.toMatch(PAST_ASCII);
  }
});

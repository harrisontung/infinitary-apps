import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { build } from "vite";
import { REPO_ROOT } from "./moduleRunner.ts";

/**
 * Builds Infinitary's extension for the person's own Chrome (docs/task-browser.md, "The person's own Chrome") as one
 * folder Chrome loads unpacked: its manifest and its one worker.
 *
 *   node scripts/build-chrome-extension.ts --out <folder>
 */
export async function buildChromeExtension(out: string): Promise<void> {
  const from = join(REPO_ROOT, "src/chromeExtension");
  mkdirSync(out, { recursive: true });
  await build({
    configFile: false,
    logLevel: "warn",
    resolve: {
      alias: { "@core": join(REPO_ROOT, "src/core"), "@shared": join(REPO_ROOT, "src/shared") },
    },
    build: {
      outDir: out,
      emptyOutDir: false,
      target: "chrome125",
      // Chrome's store asks for code a person can read.
      minify: false,
      lib: { entry: join(from, "worker.ts"), formats: ["es"], fileName: () => "worker.js" },
    },
  });
  copyFileSync(join(from, "manifest.json"), join(out, "manifest.json"));
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { out: { type: "string" } } });
  if (!values.out) throw new Error("name the folder to build into: --out <folder>");
  await buildChromeExtension(values.out);
}

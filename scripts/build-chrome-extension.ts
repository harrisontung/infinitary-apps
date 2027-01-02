import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { build } from "vite";
import { REPO_ROOT } from "./moduleRunner.ts";

/** The extension's own words, each by the catalog's file and name (docs/i18n.md). */
const WORDS = {
  description: ["task.json", "taskBrowserExtension"],
  takeControl: ["card.json", "cardBrowserTakeControl"],
  returnControl: ["card.json", "cardBrowserReturnControl"],
} as const;

/** Chrome's names for the languages it names otherwise. */
const CHROME_LANGUAGES: Record<string, string> = {
  "pt-BR": "pt_BR",
  "zh-Hans": "zh_CN",
  "zh-Hant": "zh_TW",
};

/**
 * Builds Infinitary's extension for the person's own Chrome (docs/task-browser.md, "The person's own Chrome") as one
 * folder Chrome loads unpacked: its manifest, its one worker and its words in every language of the app's catalog.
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
  const messages = join(REPO_ROOT, "src/shared/i18n/messages");
  for (const language of readdirSync(messages)) {
    const folder = join(out, "_locales", CHROME_LANGUAGES[language] ?? language);
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "messages.json"),
      `${JSON.stringify(
        Object.fromEntries(
          Object.entries(WORDS).map(([name, [area, key]]) => {
            const message = JSON.parse(readFileSync(join(messages, language, area), "utf8"))[key];
            if (typeof message !== "string") throw new Error(`${language}/${area} has no ${key}`);
            return [name, { message }];
          }),
        ),
        null,
        2,
      )}\n`,
    );
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { out: { type: "string" } } });
  if (!values.out) throw new Error("name the folder to build into: --out <folder>");
  await buildChromeExtension(values.out);
}

import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "@playwright/test";
import electronPath from "electron";
import { hermeticEnv } from "../e2e/launch";
import { stopWithWorker } from "../e2e/workerApps";
import { importMetaOf } from "./cjsBundle";
import { claimedPort } from "./claimedPort";
import { CHROMIUM_HOST_RULES } from "./closedRun";
import { scratchDir } from "./scratchDirs";

/** What a fixture's own Electron reads: its steps, a folder of its own and the file its answers go to. */
export type BrowserEntryRun<Step> = { steps: Step[]; evidence: string; answers: string };

/**
 * Runs the steps on the real core and built-in engine, in an Electron of the
 * fixture's own (`tests/fixtures/<fixture>/entry.ts`), and gives each one's
 * answer by name.
 */
export async function answersTo<Step>(
  fixture: string,
  steps: Step[],
): Promise<Record<string, unknown>> {
  const dir = scratchDir(`infinitary-${fixture}-`);
  const userDataDir = scratchDir(`infinitary-${fixture}-data-`);
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve("vite"))("esbuild") as {
    build: (options: unknown) => Promise<unknown>;
  };
  const entry = join(dir, "entry.cjs");
  await build({
    entryPoints: [`tests/fixtures/${fixture}/entry.ts`],
    bundle: true,
    platform: "node",
    format: "cjs",
    define: importMetaOf(entry),
    external: ["electron"],
    tsconfig: "tsconfig.node.json",
    outfile: entry,
    logLevel: "error",
  });
  const run: BrowserEntryRun<Step> = { steps, evidence: dir, answers: join(dir, "answers.json") };
  const runFile = join(dir, "run.json");
  writeFileSync(runFile, JSON.stringify(run));
  stopWithWorker(userDataDir);
  await promisify(execFile)(
    electronPath as unknown as string,
    [
      `--user-data-dir=${userDataDir}`,
      "--use-mock-keychain",
      `--host-resolver-rules=${CHROMIUM_HOST_RULES}`,
      ...(process.platform === "linux" ? ["--disable-gpu"] : []),
      entry,
      runFile,
    ],
    {
      timeout: 100_000,
      env: hermeticEnv({
        userDataDir,
        homeDir: scratchDir(`infinitary-${fixture}-home-`),
        loopbackPort: String(await claimedPort()),
      }),
    },
  );
  await test.info().attach("answers", { path: run.answers, contentType: "application/json" });
  return JSON.parse(readFileSync(run.answers, "utf8"));
}

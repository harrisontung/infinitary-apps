import { createRequire } from "node:module";
import { join } from "node:path";
import { importMetaOf } from "../helpers/cjsBundle";

/**
 * The task browser alone, bundled for a journey to run in the app's main
 * process with no task behind it: the core's `TaskBrowsers` and the built-in
 * engine's host. Answers the bundle's path.
 */
export async function browserProbe(dir: string): Promise<string> {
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
  return bundle;
}

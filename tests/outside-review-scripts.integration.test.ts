import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { nodeLoads } from "../scripts/node-imports.ts";
import { loadYamlFile } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

type Step = { run?: string; with?: Record<string, unknown> };
const ROOT = resolve(import.meta.dirname, "..");
const { jobs } = loadYamlFile(".github/workflows/outside-review.yml") as {
  jobs: Record<string, { steps: Step[] }>;
};

/** Each project script a step names, in a `node` command or in github-script's own import. */
const scriptsOf = (step: Step): string[] =>
  `${step.run ?? ""}\n${step.with?.script ?? ""}`.match(/\bscripts\/[\w./-]+\.(?:ts|mjs)\b/g) ?? [];

/**
 * Stands in for the package registry: `npm install --prefix <folder> <name>@<version>` copies the
 * project's own installed package, at that version alone. Without `--prefix` it refuses, because the
 * real npm then resolves the checkout's whole package.json and ends in ERESOLVE.
 */
const NPM = String.raw`#!/bin/sh
set -e
prefix= spec=
while [ $# -gt 0 ]; do
  case "$1" in
    --prefix) prefix="$2"; shift ;;
    install | -*) ;;
    *) spec="$1" ;;
  esac
  shift
done
if [ -z "$prefix" ]; then echo "npm error code ERESOLVE" >&2; exit 1; fi
name="$(echo "$spec" | sed 's/@[^@]*$//')"
version="$(echo "$spec" | sed 's/.*@//')"
if ! grep -qF "\"version\": \"$version\"" "$PROJECT_MODULES/$name/package.json"; then
  echo "the project does not install $spec" >&2
  exit 1
fi
mkdir -p "$prefix/node_modules/$name"
cp -RL "$PROJECT_MODULES/$name/." "$prefix/node_modules/$name/"
`;

// The intent is run 52568562279, the workflow's first: its list job installed nothing and ended with
// "Cannot find package '@toon-format/toon'", while every test ran beside a filled node_modules.
it.each(Object.entries(jobs))(
  "loads the scripts of GitHub's review %s job with only what the job installed before them",
  (_id, { steps }) => {
    const temp = scratchDir("outside-review-job-");
    const checkout = join(temp, "checkout");
    const bin = join(temp, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "npm"), NPM);
    chmodSync(join(bin, "npm"), 0o755);
    const scripts = steps.flatMap(scriptsOf);
    for (const file of ["package.json", ...nodeLoads(ROOT, scripts).files])
      cpSync(join(ROOT, file), join(checkout, file));
    const run = (command: string, args: string[]) => {
      const { status, stderr } = spawnSync(command, args, {
        cwd: checkout,
        encoding: "utf8",
        env: {
          ...process.env,
          NODE_PATH: "",
          PATH: `${bin}${delimiter}${process.env.PATH}`,
          PROJECT_MODULES: join(ROOT, "node_modules"),
          RUNNER_TEMP: temp,
        },
      });
      expect(status, `${args.at(-1)}\n${stderr}`).toBe(0);
    };

    expect(scripts).not.toEqual([]);
    for (const step of steps) {
      if (step.run?.includes("npm install")) run("bash", ["-eo", "pipefail", "-c", step.run]);
      for (const file of scriptsOf(step))
        run(process.execPath, [
          "--input-type=module",
          "--eval",
          "await import(process.argv[1])",
          pathToFileURL(join(checkout, file)).href,
        ]);
    }
  },
);

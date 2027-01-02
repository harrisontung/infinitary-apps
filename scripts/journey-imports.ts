/**
 * What a journey and its helpers import, and which exports of a helper a
 * change alters: the reading behind rules 2, 3 and 12 to 14 of the journeys
 * a change can break (./affected-journeys.ts, which passes these on to its
 * importers).
 */
import { existsSync } from "node:fs";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { names } from "./journey-words.ts";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

/** A module of the product, as opposed to the test code a journey runs. */
export const isSource = (file: string) => file.startsWith("src/");

/** Relative imports and re-exports of a TypeScript file, resolved to repository paths. */
export function importsOf(
  file: string,
  source: string,
  exists: (file: string) => boolean = (candidate) => existsSync(join(ROOT, candidate)),
): string[] {
  const found: string[] = [];
  const pattern = /(?:from|import)\s*\(?\s*["']([^"']+)["']/g;
  for (const [, specifier] of source.matchAll(pattern)) {
    if (!specifier || !(specifier.startsWith(".") || (specifier.startsWith("@shared/") || specifier.startsWith("@core/")))) continue;
    const base = specifier.startsWith("@shared/")
      ? join("src/shared", specifier.slice("@shared/".length))
      : specifier.startsWith("@core/")
        ? join("src/core", specifier.slice("@core/".length))
        : normalize(join(dirname(file), specifier));
    for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), base]) {
      if (exists(candidate) && /\.tsx?$/.test(candidate)) {
        found.push(candidate);
        break;
      }
    }
  }
  return found;
}

/**
 * The data files a module imports by relative path, such as a runbook's JSON or
 * a stylesheet read as text; a bundler query such as `?raw` is not part of it.
 */
export function dataImportsOf(file: string, source: string): string[] {
  const found: string[] = [];
  for (const [, specifier] of source.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
    const path = specifier?.replace(/\?.*$/, "") ?? "";
    if (path.startsWith(".") && extname(path) && !/\.[cm]?[jt]sx?$/.test(path))
      found.push(normalize(join(dirname(file), path)));
  }
  return found;
}

export function closureOf(
  entry: string,
  read: (file: string) => string | undefined,
  cache: Map<string, string[]> = new Map(),
): string[] {
  const seen = new Set<string>();
  const walk = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    let imports = cache.get(file);
    if (!imports) {
      const source = read(file);
      imports =
        source === undefined ? [] : importsOf(file, source, (candidate) => read(candidate) !== undefined);
      cache.set(file, imports);
    }
    // Only the test code a journey runs is walked into - `tests/e2e`, the shared
    // helpers under `tests/` and a script it imports. A module of `src/` is a
    // leaf, since what its own imports change reaches a journey through the
    // hooks and words below, or one import further under rule 14, not through
    // this closure.
    if (!isSource(file)) for (const next of imports) walk(next);
  };
  walk(entry);
  return [...seen];
}

/** Top-level helper declarations; keep this package-free for choose-journeys. */
function declarations(source: string): Map<string, { text: string; exported: boolean }> {
  const result = new Map<string, { text: string; exported: boolean }>();
  const pattern =
    /^(export\s+)?(?:declare\s+)?(?:async\s+)?(?:function|const|let|class|type|interface|enum)\s+([\w$]+)/gm;
  const starts = [...source.matchAll(pattern)];
  for (const [index, start] of starts.entries()) {
    const end = starts[index + 1]?.index ?? source.length;
    // A declaration's leading documentation belongs to it, not its predecessor.
    let text = source.slice(start.index, end).trim();
    const comment = text.lastIndexOf("/**");
    if (comment >= 0 && /^\/\*\*(?:(?!\*\/)[\s\S])*\*\/\s*$/.test(text.slice(comment)))
      text = text.slice(0, comment).trim();
    result.set(start[2] ?? "", { text, exported: Boolean(start[1]) });
  }
  for (const match of source.matchAll(/^export\s*\{([^}]+)\}(?:\s+from\s+["'][^"']+["'])?/gm)) {
    for (const item of (match[1] ?? "").split(",")) {
      const [local, alias] = item
        .trim()
        .replace(/^type\s+/, "")
        .split(/\s+as\s+/);
      if (local) {
        const name = alias ?? local;
        const declaration = name === local ? result.get(local)?.text : "";
        result.set(name, { text: `${declaration ?? ""}\n${match[0]}`, exported: true });
      }
    }
  }
  for (const match of source.matchAll(/^export default\s+([\s\S]*?)(?=^export |$(?![\s\S]))/gm))
    result.set("default", { text: match[0].trim(), exported: true });
  return result;
}

/** Changed exports, including exports using an edited private declaration. */
export function changedExports(before: string, after: string): Set<string> {
  const old = declarations(before);
  const next = declarations(after);
  const all = new Set([...old.keys(), ...next.keys()]);
  const changed = new Set([...all].filter((name) => old.get(name)?.text !== next.get(name)?.text));
  // Imports and top-level setup have no declaration owner. They can affect any export.
  const preamble = (source: string) =>
    source.slice(
      0,
      source.search(
        /^(?:export\s+)?(?:async\s+)?(?:function|const|let|class|type|interface|enum)\s/m,
      ),
    );
  if (preamble(before) !== preamble(after)) for (const name of all) changed.add(name);
  let grew = true;
  while (grew) {
    grew = false;
    for (const name of all) {
      if (changed.has(name)) continue;
      const text = `${old.get(name)?.text ?? ""}\n${next.get(name)?.text ?? ""}`;
      if ([...changed].some((dependency) => names(text, dependency))) {
        changed.add(name);
        grew = true;
      }
    }
  }
  return new Set(
    [...changed].filter((name) => old.get(name)?.exported || next.get(name)?.exported),
  );
}

/** The imported name is the original export, not a local alias. */
export function importsChangedName(
  file: string,
  source: string,
  target: string,
  exports: Set<string>,
  read: (file: string) => string | undefined,
): boolean {
  for (const match of source.matchAll(
    /(?:import|export)\s+(type\s+)?(\{[^}]+\}|\*(?:\s+as\s+\w+)?|[\w$]+(?:\s*,\s*\{[^}]+\})?)\s+from\s*["']([^"']+)["']/g,
  )) {
    const clause = match[2] ?? "";
    const statement = `import "${match[3]}"`;
    if (!importsOf(file, statement, (path) => read(path) !== undefined).includes(target)) continue;
    if (/\*/.test(clause)) return exports.size > 0;
    if (!clause.startsWith("{") && exports.has("default")) return true;
    const named = clause.match(/\{([^}]+)\}/)?.[1];
    if (
      named?.split(",").some((item) =>
        exports.has(
          item
            .trim()
            .replace(/^type\s+/, "")
            .split(/\s+as\s+/)[0] ?? "",
        ),
      )
    )
      return true;
  }
  return false;
}

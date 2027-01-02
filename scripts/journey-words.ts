/**
 * The hooks, sentences, served words and symbols a change's diff adds,
 * removes or draws, and whether a journey's text reads them: the reading
 * behind rules 3 to 6 and 10 of the journeys a change can break
 * (./affected-journeys.ts, which passes these on to its importers).
 */
import { editedScreenText, screenRanges } from "./screen-journeys.ts";

/**
 * A built-in runbook's panel folder, such as Batches: product code kept beside
 * its runbook's text, which the window mounts in frames like the app's own
 * panels (docs/ui-plugins.md, "A folder that waits on a gate"; INF-16958).
 */
const RUNBOOK_PANELS = "resources/runbooks/*/panel/";

/**
 * The folders whose files draw what a journey reads on screen: the window's
 * own code, the app's own panels, which the window mounts in frames though no
 * journey imports them (docs/ui-plugins.md, "The app's own panels are
 * ordinary folders"; INF-16956), and the built-in runbooks' panels. A `*`
 * stands for one folder name (`inFolders`).
 */
export const SCREEN_FOLDERS = ["src/renderer/", "src/panels/", RUNBOOK_PANELS] as const;

/**
 * The folders whose diff the hook, sentence, drawn-hook and served-word rules
 * (4, 5, 6 and 10) read: the product's source, and the built-in runbooks'
 * panels, which no other rule reads.
 */
export const DIFF_FOLDERS = ["src/", RUNBOOK_PANELS] as const;

/** The file lies under one of `folders`, where a `*` stands for one folder name. */
export function inFolders(file: string, folders: readonly string[]): boolean {
  return folders.some((folder) =>
    new RegExp(`^${folder.replaceAll(".", "\\.").replaceAll("*", "[^/]+")}`).test(file),
  );
}

/** A unit test beside the product, which draws and serves nothing a journey reads. */
const isProductTest = (file: string) => /\.(?:test|spec)\.[^/]+$/.test(file);

/** The `data-*` hooks and the sentences of two or more words a source diff adds or removes. */
export function tokensOfDiff(diff: string): { hooks: Set<string>; sentences: Set<string> } {
  const hooks = new Set<string>();
  const sentences = new Set<string>();
  // Cancellation is per file: moving words between files still changes both owners.
  for (const part of diff.split(/^diff --git /m)) {
    if (isProductTest(part.match(/^a\/(\S+)/)?.[1] ?? "")) continue;
    const sides = [new Set<string>(), new Set<string>()];
    const phrases = [new Set<string>(), new Set<string>()];
    for (const line of part.split("\n")) {
      if (!/^[+-](?![+-])/.test(line)) continue;
      const side = line.startsWith("+") ? 0 : 1;
      const text = line.slice(1);
      for (const [hook] of text.matchAll(/\bdata-[a-z][a-z0-9-]*/g)) sides[side]?.add(hook);
      for (const [, , sentence] of text.matchAll(/(["'`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)) {
        const words = (sentence ?? "").trim();
        if (/^[^\s${}<>=]+(?:\s+[^\s${}<>=]+)+$/.test(words) && words.length >= 8)
          phrases[side]?.add(words);
      }
    }
    for (const [index, side] of sides.entries())
      for (const hook of side) if (!sides[1 - index]?.has(hook)) hooks.add(hook);
    for (const [index, side] of phrases.entries())
      for (const phrase of side) if (!phrases[1 - index]?.has(phrase)) sentences.add(phrase);
  }
  return { hooks, sentences };
}

/**
 * The quoted strings of two or more words each source file's diff adds and
 * removes, keyed by file: the served words a stand-in reads by pattern or by
 * a tool's name (`readsServedWords`). App unit tests serve nothing.
 */
export function servedStrings(diff: string): Map<string, { added: string[]; removed: string[] }> {
  const byFile = new Map<string, { added: string[]; removed: string[] }>();
  for (const part of diff.split(/^diff --git /m)) {
    const path = part.match(/a\/(\S+)/)?.[1];
    if (!path || !inFolders(path, DIFF_FOLDERS) || isProductTest(path)) continue;
    const sides = { added: [] as string[], removed: [] as string[] };
    for (const line of part.split("\n")) {
      if (!/^[+-](?![+-])/.test(line)) continue;
      // A comment serves nothing.
      if (/^\s*(?:\/\/|\*|\/\*)/.test(line.slice(1))) continue;
      const into = line.startsWith("+") ? sides.added : sides.removed;
      for (const [, , text] of line.slice(1).matchAll(/(["'`])((?:(?!\1)[^\\\n]|\\.)*)\1/g))
        // A single word is a value of the code, such as `"checked"`, not served words.
        if (/\S\s+\S/.test(text ?? "")) into.push(text ?? "");
    }
    if (sides.added.length || sides.removed.length) byFile.set(path, sides);
  }
  return byFile;
}

/**
 * The regular-expression literals a journey's text reads words with, each
 * holding a literal word of four or more letters: a pattern with none, such
 * as `/(\S+)/`, matches any words and names no change.
 */
export function patternsIn(text: string): RegExp[] {
  const found: RegExp[] = [];
  // A slash after a keyword such as `return` opens a pattern too. Skipping
  // that one read its closing slash as an opening one, so
  // `return /^running: /m.test(printed) || /^code: BUSY$/m` gave the pattern
  // "m.test(printed) || ", whose empty alternative matches any text. English
  // words such as `in` and `of` stay out: a comment's "in /path/" is no pattern.
  for (const [, body, flags] of text.matchAll(
    /(?<=(?:[(=,:!&|?]|\b(?:return|throw|case|yield|await|typeof))\s*)\/((?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])*)\/([dgimsuy]*)/g,
  )) {
    const literal = (body ?? "").replace(/\\./g, " ").replace(/\[[^\]]*\]/g, " ");
    if (!/[A-Za-z]{4,}/.test(literal)) continue;
    try {
      found.push(new RegExp(body ?? "", (flags ?? "").replace(/[gy]/g, "")));
    } catch {
      // Not a pattern, such as a division that looks like one.
    }
  }
  return found;
}

/** The tools a stand-in scripts by name, as `name: "check_change"`. */
export function scriptedTools(text: string): Set<string> {
  return new Set(
    [...text.matchAll(/\bname:\s*["']([a-z]+(?:_[a-z]+)+)["']/g)].map(([, tool]) => tool ?? ""),
  );
}

/**
 * Whether the words a reader takes from a file's served strings differ
 * between the two sides: the same match on both sides is moved, not changed.
 */
export function readsDifferently(
  sides: { added: string[]; removed: string[] },
  reader: (text: string) => string[],
): string | undefined {
  const count = (strings: string[]) => {
    const seen = new Map<string, number>();
    for (const text of strings) for (const word of reader(text)) seen.set(word, (seen.get(word) ?? 0) + 1);
    return seen;
  };
  const added = count(sides.added);
  const removed = count(sides.removed);
  for (const [word, times] of added) if (removed.get(word) !== times) return word;
  for (const [word, times] of removed) if (added.get(word) !== times) return word;
  return undefined;
}

/**
 * The phrase is the whole of one quoted string, not a fragment of a longer
 * quote or of a longer line. The same quote reader as `tokensOfDiff`.
 */
export function holdsPhrase(text: string, phrase: string): boolean {
  for (const match of text.matchAll(/(["'`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)) {
    if ((match[2] ?? "").trim() === phrase) return true;
  }
  return false;
}

/** The hook is a whole token, not a piece of a longer hook name or a path. */
export function holdsHook(text: string, hook: string): boolean {
  const escaped = hook.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![A-Za-z0-9-])${escaped}(?![A-Za-z0-9-])`).test(text);
}

/** Every `data-*` hook an edited screen region draws, before or after the change. */
export function ownedHooks(
  changed: readonly string[],
  read: (file: string) => string | undefined,
  readBefore?: (file: string) => string | undefined,
  sourceDiff = "",
): Map<string, Set<string>> {
  const owned = new Map<string, Set<string>>();
  for (const file of changed) {
    if (!inFolders(file, SCREEN_FOLDERS) || isProductTest(file)) continue;
    const hooks = new Set<string>();
    for (const side of ["before", "after"] as const) {
      const text = (side === "before" ? readBefore?.(file) : read(file)) ?? "";
      const ranges = screenRanges(sourceDiff, file, side);
      // With no hunk/source (including callers supplying only paths), retain
      // whole-file coverage. A deleted owner still contributes its old hooks.
      const region = ranges.length ? editedScreenText(file, text, ranges) : text;
      for (const [hook] of region.matchAll(/(?<![A-Za-z0-9-])data-[a-z][a-z0-9-]*/g))
        hooks.add(hook);
    }
    if (hooks.size > 0) owned.set(file, hooks);
  }
  return owned;
}

const NOT_A_SYMBOL = new Set([
  "string",
  "boolean",
  "number",
  "object",
  "undefined",
  "null",
  "true",
  "false",
  "return",
  "const",
  "function",
  "export",
  "import",
  "type",
  "from",
  "optional",
  "literal",
  "enum",
  "array",
  "record",
  "unknown",
  "void",
  "async",
  "await",
  "Record",
  "Omit",
  "Partial",
  "Promise",
]);

/**
 * Symbols a shared-module diff adds or removes: a property key of four or
 * more letters or an export, with at least one capital letter.
 * A name on both sides of the diff was moved, not changed. A name shorter
 * than four letters (`run`, `id`, `text`) does not name the change.
 */
export function symbolsOfDiff(diff: string): Map<string, Set<string>> {
  const byFile = new Map<string, Set<string>>();
  for (const part of diff.split(/^diff --git /m)) {
    const path = part.match(/a\/(\S+)/)?.[1];
    // A unit test under src/shared is not a module a journey imports.
    if (!path?.startsWith("src/shared/") || /\.(?:test|spec)\./.test(path)) continue;
    const added = new Set<string>();
    const removed = new Set<string>();
    for (const line of part.split("\n")) {
      if (!/^[+-](?![+-])/.test(line)) continue;
      const text = line.slice(1);
      // A colon in a comment ("holds: a line") is not a property.
      if (/^\s*(\/\/|\*|\/\*)/.test(text)) continue;
      const into = line.startsWith("+") ? added : removed;
      const code = text.replace(/(["'`])((?:(?!\1)[^\\\n]|\\.)*)\1/g, "").replace(/\/\/.*$/, "");
      // A key at the start of a line or after `{` or `,`. A parameter
      // (`event: FmEvent`) is not a symbol the change introduced.
      for (const match of code.matchAll(/(?:^|[{,])\s*([A-Za-z_$][\w$]{3,})\s*\??\s*:/g)) {
        if (/[A-Z]/.test(match[1] ?? "") && !NOT_A_SYMBOL.has(match[1] ?? ""))
          into.add(match[1] ?? "");
      }
      for (const match of code.matchAll(
        /\bexport\s+(?:async\s+)?(?:function|const|let|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/g,
      )) {
        if (/[A-Z]/.test(match[1] ?? "")) into.add(match[1] ?? "");
      }
    }
    const delta = new Set<string>();
    for (const name of added) if (name && !removed.has(name)) delta.add(name);
    for (const name of removed) if (name && !added.has(name)) delta.add(name);
    if (delta.size > 0) byFile.set(path, delta);
  }
  return byFile;
}

/** The text names the symbol as a whole word. */
export function names(text: string, symbol: string): boolean {
  const escaped = symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}\\b`).test(text);
}

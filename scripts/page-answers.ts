/**
 * A page's answer never converts on a phone's main thread (docs/ios.md, "What may run on the main thread";
 * docs/android/ui-thread.md). A panel's read of a whole board is megabytes, and turning it into web values there froze
 * the app on each read.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { blankSwift } from "./affected-phone.ts";

export const PAGE_ROOTS = [
  "ios/Infinitary/InfinitaryApp",
  "ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit",
  "android/app/src/main/kotlin",
] as const;

/** What a page's ask is answered from: every function here runs on the main actor unless it says `@concurrent`. */
export const PAGE_READS =
  "ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/ReadOnlySession+PageReads.swift";

type Listing = { path: string; code: string; why: string };

/** The conversions that stay on the main thread, each once in its file and never of what a read brought. */
export const LISTED_ANSWERS: readonly Listing[] = [
  {
    path: "ios/Infinitary/InfinitaryApp/PanelWebView.swift",
    code: "answer.foundation",
    why: "says whether the phone took a card the panel made, a few words the phone writes itself",
  },
  {
    path: "ios/Infinitary/InfinitaryApp/PanelWebView.swift",
    code: "session.panelAsk",
    why: "reads one piece of a kept file for the phone's own file viewer; the page hears only whether it opened",
  },
  {
    path: "ios/Infinitary/InfinitaryApp/CardWebView.swift",
    code: "result.foundation",
    why: "the computer's receipt for a choice, a few fields",
  },
  {
    path: PAGE_READS,
    code: "$0.foundation",
    why: "the arguments of the ask on their way to the computer, which a page's read keeps small",
  },
  {
    path: "android/app/src/main/kotlin/com/getinfinitary/app/PanelPage.kt",
    code: "PhoneJson.write",
    why: "answers with yes, no or a few words the phone writes itself; what a read brought goes through answerRead",
  },
  {
    path: "android/app/src/main/kotlin/com/getinfinitary/app/PanelPage.kt",
    code: "session.panelAsk",
    why: "reads one piece of a kept file for the phone's own file viewer; the page hears only whether it opened",
  },
  {
    path: "android/app/src/main/kotlin/com/getinfinitary/app/CardBody.kt",
    code: "PhoneJson.write",
    why: "answers with yes, no, a choice's receipt or a few words the phone writes itself; what a read brought goes through answerRead",
  },
  {
    path: "android/app/src/main/kotlin/com/getinfinitary/app/SharePreview.kt",
    code: "PhoneJson.write",
    why: "answers every ask with an empty list",
  },
];

export type Conversion = { path: string; line: number; code: string };

export const readsPages = (path: string) =>
  PAGE_ROOTS.some((root) => path.startsWith(`${root}/`)) && /\.(?:swift|kt)$/.test(path);

/** The end of the bracket that opens at or after `from`, or undefined where nothing closes it. */
function closing(code: string, from: number, open: string, close: string): number | undefined {
  let depth = 0;
  for (let at = code.indexOf(open, from); at >= 0 && at < code.length; at++) {
    if (code[at] === open) depth++;
    if (code[at] === close && --depth === 0) return at + 1;
  }
  return undefined;
}

type Body = { head: string; from: number; to: number };

/** Each function's words before its body, and its body's place. */
function bodies(code: string): Body[] {
  const found: Body[] = [];
  for (const named of code.matchAll(/^[^\n{}]*\b(?:func|fun)\b/gm)) {
    const params = closing(code, named.index + named[0].length, "(", ")");
    if (params === undefined) continue;
    const from = code.indexOf("{", params);
    // A requirement or a one-line Kotlin function has no body of its own before the next declaration.
    if (from < 0 || /\b(?:func|fun)\b|\n\s*\n/.test(code.slice(params, from))) continue;
    const to = closing(code, from, "{", "}");
    if (to !== undefined) found.push({ head: code.slice(named.index, from), from, to });
  }
  return found;
}

const SWIFT_CONVERTS = /[\w$)\]]*\.foundation\b|\bJSON(?:Decoder|Encoder|Serialization)\b|\bsession\.panelAsk\b/g;
const KOTLIN_CONVERTS = /\bPhoneJson\.write\b|\bencodeToString\b|\b(?:session\.(?:panelAsk|read)|assets\.(?:data|library))\b/g;

export function conversionsIn(path: string, text: string): Conversion[] {
  const code = blankSwift(text);
  const found = new Map<number, Conversion>();
  const swift = path.endsWith(".swift");
  // A Kotlin conversion is off the UI thread only inside one of these.
  const away: [number, number][] = [];
  if (!swift)
    for (const moved of code.matchAll(/\bwithContext\(Dispatchers\.(?:Default|IO)\)\s*(?=\{)/g))
      away.push([moved.index, closing(code, moved.index, "{", "}") ?? moved.index]);
  for (const { head, from, to } of bodies(code)) {
    if (swift ? path !== PAGE_READS && !/\breplyHandler\b/.test(head) : !/\bJavaScriptReplyProxy\b/.test(head)) continue;
    if (swift && /@concurrent\b/.test(head)) continue;
    for (const call of code.slice(from, to).matchAll(swift ? SWIFT_CONVERTS : KOTLIN_CONVERTS)) {
      const at = from + call.index;
      if (away.some(([start, end]) => at > start && at < end)) continue;
      // What a read brought may go straight to the one answer written off the UI thread.
      const before = code.slice(Math.max(code.lastIndexOf("\n", at), code.lastIndexOf("{", at)) + 1, at);
      if (/^(?:session|assets)\./.test(call[0]) && !swift && /\banswerRead\(/.test(before)) continue;
      found.set(at, { path, line: code.slice(0, at).split("\n").length, code: call[0] });
    }
  }
  return [...found.values()].sort((a, b) => a.line - b.line);
}

export function answerProblems(found: readonly Conversion[], listed: readonly Listing[]): string[] {
  const problems: string[] = [];
  const same = (one: { path: string; code: string }, other: { path: string; code: string }) =>
    one.path === other.path && one.code === other.code;
  for (const conversion of found)
    if (!listed.some((entry) => same(entry, conversion)))
      problems.push(
        `${conversion.path}:${conversion.line}: ${conversion.code} turns a page's answer into values on the main thread, which freezes the app on a big answer; hand the page text instead (panelAskText on the iPhone, answerRead on Android), or, if the answer is always small, list it in LISTED_ANSWERS in scripts/page-answers.ts with why`,
      );
  for (const entry of listed) {
    const count = found.filter((conversion) => same(entry, conversion)).length;
    const name = `scripts/page-answers.ts: LISTED_ANSWERS holds ${entry.code} in ${entry.path}`;
    if (!entry.why.trim()) problems.push(`${name} with no reason`);
    if (count === 0) problems.push(`${name}, which is no longer there; remove the entry`);
    if (count > 1) problems.push(`${name} once, and the file now has ${count}; hand the new one over as text`);
  }
  return problems;
}

export function treeConversions(root: string): Conversion[] {
  return execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...PAGE_ROOTS],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter((path) => readsPages(path) && existsSync(resolve(root, path)))
    .flatMap((path) => {
      const text = readFileSync(resolve(root, path), "utf8");
      return path === PAGE_READS || /\breplyHandler\b|\bJavaScriptReplyProxy\b/.test(text) ? conversionsIn(path, text) : [];
    });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const found = treeConversions(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
  const problems = answerProblems(found, LISTED_ANSWERS);
  for (const problem of problems) console.error(problem);
  if (problems.length) {
    console.error(`page answers: ${problems.length} problem(s)`);
    process.exitCode = 1;
  } else console.log(`page answers: ${found.length} small conversion(s) on a phone's main thread, each listed`);
}

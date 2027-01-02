/**
 * Refuses work the core starts without waiting outside its one owner
 * (`src/core/background.ts`, docs/background-work.md): a bare `void call()`,
 * a promise chain nobody takes, or a plain call of a function the same file
 * shows to answer a promise, whose end nothing can wait for.
 *
 *   node scripts/background-starts.ts          exits 1 naming each new one
 *   node scripts/background-starts.ts --list   the old ones left, by file
 *
 * The old ones left are the list, and it only shrinks: a change may hold no
 * start its base does not. They are read from the base's code instead of a
 * committed list, which reads out of step once main or a batch neighbor
 * splits a file (INF-16913, `fileProblems` in `main-thread-waits.ts`). Each
 * is known by what it calls, and a function without a name by its own code, so
 * one moved to another file adds none. What that lets through: a new start
 * that makes the same call as one that went, and, within one file, a start of
 * a function without a name in place of another, which reads as an edit of it.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { baseRef } from "./check-changed.ts";
import { foundAtBase } from "./main-thread-waits.ts";

const ROOT = "src/core";
const OWNER = "src/core/background.ts";
const CHAINS = new Set(["then", "catch", "finally"]);

/** `unnamed` is the code of the functions without a name that `call` only marks. */
export type Start = { path: string; line: number; call: string; unnamed?: string };

const UNNAMED = "(a function)";

export const readsFile = (path: string): boolean =>
  path.startsWith(`${ROOT}/`) &&
  path !== OWNER &&
  /\.tsx?$/.test(path) &&
  !/\.(test|fixture)\.tsx?$|TestKit\.ts$/.test(path);

/** What a start calls, without the arguments, which may hold any amount of code. */
function calls(node: ts.Expression): string {
  if (ts.isCallExpression(node)) return `${calls(node.expression)}()`;
  if (ts.isPropertyAccessExpression(node))
    return `${calls(node.expression)}${node.questionDotToken ? "?" : ""}.${node.name.text}`;
  if (ts.isParenthesizedExpression(node)) return calls(node.expression);
  if (ts.isIdentifier(node)) return node.text;
  if (node.kind === ts.SyntaxKind.ThisKeyword) return "this";
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return UNNAMED;
  if (ts.isNewExpression(node)) return `new ${calls(node.expression)}()`;
  return node.getText().replace(/\s+/g, " ");
}

/** The code of the functions without a name among what a start calls. */
function unnamedIn(node: ts.Expression): string {
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node))
    return node.getText().replace(/\s+/g, " ");
  if (
    ts.isCallExpression(node) ||
    ts.isPropertyAccessExpression(node) ||
    ts.isParenthesizedExpression(node)
  )
    return unnamedIn(node.expression);
  return "";
}

const isPromise = (type: ts.TypeNode | undefined): boolean =>
  type !== undefined &&
  (ts.isUnionTypeNode(type)
    ? type.types.some(isPromise)
    : ts.isTypeReferenceNode(type) && /^Promise(Like)?$/.test(type.typeName.getText()));

/** Whether a call of what `node` declares answers a promise, as its own words show it. */
function answersPromise(node: ts.Node | undefined): boolean {
  if (!node) return false;
  if (ts.isParenthesizedExpression(node) || ts.isParenthesizedTypeNode(node))
    return answersPromise(ts.isParenthesizedExpression(node) ? node.expression : node.type);
  if (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node) || ts.isParameter(node))
    return answersPromise(node.type) || answersPromise(node.initializer);
  if (ts.isFunctionTypeNode(node)) return isPromise(node.type);
  if (!ts.isFunctionLike(node)) return false;
  // Calling a generator runs none of it.
  if ("asteriskToken" in node && node.asteriskToken) return false;
  const marks = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return (
    isPromise(node.type) ||
    (marks?.some(({ kind }) => kind === ts.SyntaxKind.AsyncKeyword) ?? false)
  );
}

const isNamed = (node: { name?: ts.Node }, name: string): boolean =>
  node.name !== undefined &&
  (ts.isIdentifier(node.name) || ts.isPrivateIdentifier(node.name)) &&
  node.name.text === name;

/** What the nearest scope around `from` that declares `name` declares it as. */
function declared(from: ts.Node, name: string): ts.Node | undefined {
  for (let at: ts.Node | undefined = from.parent; at; at = at.parent) {
    const here: readonly ts.Node[] =
      ts.isBlock(at) || ts.isSourceFile(at) || ts.isCaseOrDefaultClause(at)
        ? [...at.statements].flatMap((one): readonly ts.Node[] =>
            ts.isVariableStatement(one)
              ? [...one.declarationList.declarations]
              : ts.isFunctionDeclaration(one)
                ? [one]
                : [],
          )
        : ts.isFunctionLike(at)
          ? [...at.parameters]
          : [];
    const found = here.find((one) => isNamed(one as { name?: ts.Node }, name));
    if (found) return found;
  }
  return undefined;
}

/** Whether the file itself shows that `call`, which stands alone, answers a promise. */
function startsWork(call: ts.CallExpression): boolean {
  let callee: ts.Expression = call.expression;
  while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
  if (ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)) return answersPromise(callee);
  if (ts.isIdentifier(callee)) return answersPromise(declared(call, callee.text));
  if (!ts.isPropertyAccessExpression(callee)) return false;
  const name = callee.name.text;
  if (CHAINS.has(name)) return true;
  if (callee.expression.kind !== ts.SyntaxKind.ThisKeyword) return false;
  let at: ts.Node = call;
  while (at.parent && !ts.isClassLike(at)) at = at.parent;
  return ts.isClassLike(at) && at.members.some((one) => isNamed(one, name) && answersPromise(one));
}

/** The calls a statement makes and takes no answer from, each side of a condition among them. */
function callsAlone(node: ts.Expression): ts.CallExpression[] {
  if (ts.isCallExpression(node)) return [node];
  if (ts.isParenthesizedExpression(node)) return callsAlone(node.expression);
  if (ts.isConditionalExpression(node))
    return [...callsAlone(node.whenTrue), ...callsAlone(node.whenFalse)];
  if (!ts.isBinaryExpression(node)) return [];
  const { kind } = node.operatorToken;
  if (kind === ts.SyntaxKind.CommaToken) return [...callsAlone(node.left), ...callsAlone(node.right)];
  const either =
    kind === ts.SyntaxKind.AmpersandAmpersandToken ||
    kind === ts.SyntaxKind.BarBarToken ||
    kind === ts.SyntaxKind.QuestionQuestionToken;
  return either ? callsAlone(node.right) : [];
}

export function startsIn(path: string, text: string): Start[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const starts: Start[] = [];
  const add = (node: ts.Node, started: ts.Expression) => {
    const unnamed = unnamedIn(started);
    starts.push({
      path,
      line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      call: calls(started),
      ...(unnamed ? { unnamed } : {}),
    });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isVoidExpression(node)) {
      let of: ts.Expression = node.expression;
      while (ts.isParenthesizedExpression(of)) of = of.expression;
      // `void (await call())` waited already, and `void 0` starts nothing.
      if (!ts.isAwaitExpression(of) && !ts.isLiteralExpression(of)) add(node, of);
    } else if (ts.isExpressionStatement(node)) {
      for (const call of callsAlone(node.expression)) if (startsWork(call)) add(call, call);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return starts;
}

/** The starts here that `base` does not hold (the match is in this file's header). */
export function startProblems(starts: readonly Start[], base: readonly Start[]): string[] {
  const left = [...base];
  const take = (matches: (old: Start) => boolean): boolean => {
    const at = left.findIndex(matches);
    if (at >= 0) left.splice(at, 1);
    return at >= 0;
  };
  // The nearest match first, over every start, so the new one is the one named.
  const unmatched = [
    (start: Start, old: Start) => start.path === old.path && start.unnamed === old.unnamed,
    (start: Start, old: Start) => start.unnamed === old.unnamed,
    (start: Start, old: Start) => start.path === old.path,
  ].reduce<readonly Start[]>(
    (rest, matches) =>
      rest.filter((start) => !take((old) => old.call === start.call && matches(start, old))),
    starts,
  );
  return unmatched.map(
    (start) =>
      `${start.path}:${start.line}: ${start.call} starts work nothing can wait for; start it with background.start("what-it-does", ...), or with runsWithTheApp("what-it-does", ...) when it is meant to run as long as the app (docs/background-work.md)`,
  );
}

function main(): number {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const starts = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ROOT],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter((path) => readsFile(path) && existsSync(join(root, path)))
    .flatMap((path) => startsIn(path, readFileSync(join(root, path), "utf8")));
  const files = new Map<string, number>();
  for (const { path } of starts) files.set(path, (files.get(path) ?? 0) + 1);
  if (process.argv.includes("--list")) {
    for (const [path, count] of [...files].sort()) console.log(`${count}\t${path}`);
    return 0;
  }
  const base = foundAtBase(root, process.env.CHANGE_BASE || baseRef(root), starts, {
    roots: [ROOT],
    reads: readsFile,
    scan: startsIn,
  });
  const problems = startProblems(starts, base);
  for (const problem of problems) console.error(problem);
  if (problems.length) {
    console.error(`background starts: ${problems.length} problem(s)`);
    return 1;
  }
  console.log(
    `background starts: ${starts.length} left outside the owner in ${files.size} files, ${base.length} at the base`,
  );
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main();

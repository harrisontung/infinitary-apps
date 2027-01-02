import { posix, win32 } from "node:path";
import { expect, it } from "vitest";
import { isInsideFolder } from "./insideFolder";

const NAMES = ["..", "bodies", "Other", "..notes"];
const DEPTH = 5;

/** Every path of up to `DEPTH` names. */
function everyPath(): string[][] {
  let longest: string[][] = [[]];
  const all = [...longest];
  for (let depth = 1; depth <= DEPTH; depth++) {
    longest = longest.flatMap((path) => NAMES.map((name) => [...path, name]));
    all.push(...longest);
  }
  return all;
}

/** Where the names lead from `start`, walked one at a time. */
function walk(start: readonly string[], names: readonly string[]): string[] {
  const at = [...start];
  for (const name of names) {
    if (name === "..") at.pop();
    else at.push(name);
  }
  return at;
}

it.each([
  { system: "Windows", rules: win32, roots: ["C:\\", "D:\\", "\\\\pc\\share\\"] },
  { system: "a Mac and Linux", rules: posix, roots: ["/"] },
])("holds only what is beneath the folder by the rules of $system", ({ rules, roots }) => {
  const home = ["tasks", "bodies"];
  const folder = roots[0] + home.join(rules.sep);
  const wrong: string[] = [];
  for (const names of everyPath()) {
    for (const root of roots) {
      for (const start of [[], home]) {
        const at = walk(start, names);
        const beneath =
          root === roots[0] && at.length > home.length && home.every((name, i) => at[i] === name);
        const file = root + [...start, ...names].join(rules.sep);
        if (isInsideFolder(folder, file, rules) !== beneath) wrong.push(file);
      }
    }
  }
  expect(wrong).toEqual([]);
});

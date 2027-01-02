import { expect, it } from "vitest";
import { readsFile, startProblems, startsIn } from "../scripts/background-starts";

const at = (path: string, text: string) => startsIn(path, text);
const names = (problems: string[]) => problems.map((problem) => problem.split(": ")[0]);

it("finds a start nothing waits for, and none in work that is waited for, kept or owned", () => {
  const found = at(
    "src/core/a.ts",
    [
      "void save();",
      "setInterval(() => void this.read(), 5);",
      "save().catch(() => {});",
      "void (async () => save())();",
      "await save();",
      "const kept = save().then(read);",
      "return save().then(read);",
      "void (await save());",
      "void 0;",
      'background.start("save", save());',
    ].join("\n"),
  );
  expect(found.map(({ line, call }) => `${line} ${call}`)).toEqual([
    "1 save()",
    "2 this.read()",
    "3 save().catch()",
    "4 (a function)()",
  ]);
  expect(readsFile("src/core/background.ts")).toBe(false);
  expect(readsFile("src/core/a.test.ts")).toBe(false);
  expect(readsFile("src/core/orchestrator/a.ts")).toBe(true);
});

it("finds a plain call of a function its own file shows to answer a promise", () => {
  const found = at(
    "src/core/a.ts",
    `async function save() {}
const read = async () => {};
function tidy(): Promise<void> | undefined { return undefined; }
function plain() {}
class Store {
  private look: () => Promise<void> = other;
  async keep() {}
  drop() {}
  run(flush: () => Promise<void>, save: () => void) {
    this.keep();
    this.drop();
    this.look();
    flush();
    save();
  }
}
class Other { keep() {} run() { this.keep(); } }
save();
if (ready) read();
ready && tidy();
(async () => {})();
plain();
await save();
const kept = save();
elsewhere.save();`,
  );
  expect(found.map(({ line, call }) => `${line} ${call}`)).toEqual([
    "10 this.keep()",
    "12 this.look()",
    "13 flush()",
    "18 save()",
    "19 read()",
    "20 tidy()",
    "21 (a function)()",
  ]);
});

it("refuses a start the base does not hold, also in the place of one that went", () => {
  const base = at("src/core/a.ts", "void save();\nvoid read();\nvoid read();");
  // Moved to another file, as a split does, and one of them gone: the list shrank.
  expect(startProblems(at("src/core/b.ts", "void save();\nvoid read();"), base)).toEqual([]);
  // One went and another came.
  expect(names(startProblems(at("src/core/a.ts", "void save();\nvoid drop();"), base))).toEqual([
    "src/core/a.ts:2",
  ]);
  // One more of a call the base holds, named where it is new.
  const more = [...base, ...at("src/core/b.ts", "void save();")];
  expect(names(startProblems(more, base))).toEqual(["src/core/b.ts:1"]);
});

it("tells functions without a name apart by their own code", () => {
  const base = at("src/core/a.ts", "void (async () => save())();");
  // Moved, and edited where it is.
  expect(startProblems(at("src/core/b.ts", "void (async () => save())();"), base)).toEqual([]);
  expect(startProblems(at("src/core/a.ts", "void (async () => save(1))();"), base)).toEqual([]);
  // Another one, as that one went.
  expect(names(startProblems(at("src/core/b.ts", "void (async () => drop())();"), base))).toEqual([
    "src/core/b.ts:1",
  ]);
});

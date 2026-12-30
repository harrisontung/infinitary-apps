/**
 * What an outside pull request still lacks, read from git alone (docs/outside-intake.md, "Missing
 * basics"). The intent is INF-20364's approved plan, part 1: a script with no model "checks size,
 * conflict with main, a release note or exclusion, every catalog language, commit accounts and
 * maintainer edits", and "runs only main's own text checks over the merged files as data, never a
 * file from the change". Each case is a real commit in a real repository.
 */

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findBasics, type Main, Objects, readMain } from "../scripts/intake/basics";
import { basicsComment, type Missing, type SavedPull } from "../scripts/intake/basics-post.mjs";

const CATALOG = "src/shared/i18n/messages";
/** Three messages of the app's own catalog, in English and two of its languages. */
const MESSAGES: Record<string, Record<string, string>> = {
  en: { attachCancelled: "Cancelled {name}", attachRemove: "Remove {name}" },
  de: { attachCancelled: "{name} abgebrochen", attachRemove: "{name} entfernen" },
  cs: { attachCancelled: "Zrušeno: {name}", attachRemove: "Odebrat {name}" },
};
const attach = (tag: string, more: Record<string, unknown> = {}) => ({
  [`${CATALOG}/${tag}/attach.json`]: `${JSON.stringify(
    Object.fromEntries(
      Object.entries({ ...MESSAGES[tag], ...more }).toSorted(([a], [b]) => (a < b ? -1 : 1)),
    ),
    null,
    2,
  )}\n`,
});
const exclusion = (id: string) => ({
  [`release-notes/changes/${id}.json`]: JSON.stringify({
    entries: [],
    exclusions: [
      { id, reason: "Internal: a test helper reads one file fewer; nothing in the app changes." },
    ],
  }),
});

let folder = "";
let main: Main;
const git = (...args: string[]) => gitAs("octo@octo-contributor.dev", ...args);
/** The shell may name a committer of its own, which git takes before any setting. */
function gitAs(email: string, ...args: string[]) {
  const who = {
    GIT_AUTHOR_NAME: "Octo",
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: "Octo",
    GIT_COMMITTER_EMAIL: email,
  };
  return execFileSync("git", args, {
    cwd: folder,
    encoding: "utf8",
    env: { ...process.env, ...who },
  }).trim();
}
type Files = Record<string, string | null>;
/** Commits `files` on `from`, as `email`; a null file is removed. */
function commit(from: string, files: Files, email = "octo@octo-contributor.dev", also = () => {}) {
  git("checkout", "--quiet", "--detach", from);
  for (const [path, text] of Object.entries(files)) {
    if (text === null) rmSync(join(folder, path));
    else {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), text);
    }
  }
  also();
  git("add", "--all");
  gitAs(email, "commit", "--quiet", "--message", "feat: a change");
  return git("rev-parse", "HEAD");
}
/** What the script finds missing of one version. */
async function missing(head: string, pull: Partial<SavedPull> = {}): Promise<Missing> {
  const saved: SavedPull = {
    number: 50,
    head,
    lines: 10,
    unlinked: [],
    maintainerEdits: true,
    forkOwner: "User",
    commitsSettled: false,
    sizeSettled: false,
    reviewable: true,
    askable: true,
    ...pull,
  };
  const found = await findBasics(new Objects(folder), main, [saved], "2026-12-27T20:00:00.000Z");
  expect(found.failed).toEqual([]);
  expect(found.ready.length).toBe(Object.keys(found.pulls[0]!.missing).length === 0 ? 1 : 0);
  return found.pulls[0]!.missing;
}

let left = "";
beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "missing-basics-"));
  git("init", "--quiet", "--initial-branch=main");
  const code = {
    "src/core/reader.ts": "export const reads = 1;\n",
    "docs/reader.md": "One read.\n",
  };
  // Where the pull requests left main: before Czech, which main gained since, and before main changed the reader.
  mkdirSync(join(folder, "src"));
  writeFileSync(join(folder, "README.md"), "Infinitary\n");
  git("add", "--all");
  git("commit", "--quiet", "--message", "chore: start");
  left = commit("HEAD", {
    ...code,
    ...attach("en"),
    ...attach("de"),
    ...exclusion("first-reader"),
  });
  const now = commit(left, { ...attach("cs"), "src/core/reader.ts": "export const reads = 2;\n" });
  main = await readMain(new Objects(folder), now);
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe("what a version lacks", () => {
  const word = { attachPaste: "Paste {name}" };

  it("finds nothing on a version that has everything", async () => {
    const head = commit(main.sha, {
      ...exclusion("reads-less"),
      ...attach("en", word),
      ...attach("de", { attachPaste: "{name} einfügen" }),
      ...attach("cs", { attachPaste: "Vložit {name}" }),
      "docs/reader.md": "One read, then one more.\n",
    });
    expect(await missing(head)).toEqual({});
  });

  // #2154, #2160, #2200, #2241 and #2476: main gained Czech after they left it.
  it("names a language main gained since the version left it, and none it completes", async () => {
    const head = commit(left, {
      ...exclusion("pastes"),
      ...attach("en", word),
      ...attach("de", { attachPaste: "{name} einfügen" }),
    });
    const { languages, ...others } = await missing(head);
    expect(others).toEqual({});
    expect(languages!.problems).toHaveLength(1);
    expect(languages!.problems[0]).toContain("cs");
    expect(languages!.problems[0]).toContain("attachPaste");
  });

  it("names the files in conflict, and still finds a language missing beside them", async () => {
    const head = commit(left, {
      ...exclusion("conflicts"),
      ...attach("en", word),
      ...attach("de", { attachPaste: "{name} einfügen" }),
      "src/core/reader.ts": "export const reads = 3;\n",
    });
    const found = await missing(head);
    expect(Object.keys(found).toSorted()).toEqual(["conflict", "languages"]);
    expect(found.conflict).toEqual({ files: ["src/core/reader.ts"] });
  });

  it("settles a catalog both sides changed by message, so main's new words are nobody's to add", async () => {
    const now = main;
    const both = commit(main.sha, {
      ...attach("en", { attachOpen: "Open {name}" }),
      ...attach("de", { attachOpen: "{name} öffnen" }),
      ...attach("cs", { attachOpen: "Otevřít {name}" }),
    });
    main = await readMain(new Objects(folder), both);
    const head = commit(now.sha, {
      ...exclusion("both"),
      ...attach("en", word),
      ...attach("de", { attachPaste: "{name} einfügen" }),
      ...attach("cs", { attachPaste: "Vložit {name}" }),
    });
    const found = await missing(head);
    main = now;
    expect(found).toEqual({
      conflict: { files: ["cs", "de", "en"].map((tag) => `${CATALOG}/${tag}/attach.json`) },
    });
  });

  it("asks for a release note, and repeats what main's own check says of a broken one", async () => {
    expect(await missing(commit(left, { "docs/reader.md": "Two reads.\n" }))).toEqual({
      releaseNote: { problems: [] },
    });
    const broken = await missing(
      commit(left, { "release-notes/changes/broken.json": "{ entries: [" }),
    );
    expect(broken).toEqual({
      releaseNote: { problems: ["release-notes/changes/broken.json: not valid JSON"] },
    });
  });

  // #2403 changed 2,228 lines beside a generated file, and #2910 2,477.
  it("counts neither generated files nor translations against the 2,100 lines", async () => {
    const lines = (count: number) =>
      Array.from({ length: count }, (_, at) => `export const at${at} = ${at};\n`).join("");
    const generated = {
      "src/core/table.generated.ts": lines(3_000),
      [`docs-site/src/content/docs/de/page.md`]: lines(3_000),
    };
    const at = (count: number) =>
      commit(left, { ...exclusion("large"), "src/core/large.ts": lines(count), ...generated });
    // The exclusion is one line of its own.
    expect((await missing(at(2_099), { lines: 9_000 })).size).toBeUndefined();
    const over = at(2_100);
    expect((await missing(over, { lines: 9_000 })).size).toEqual({ lines: 2_101 });
    // A review asked for changes since it was accepted, so its size is the next one's to judge.
    expect((await missing(over, { lines: 9_000, sizeSettled: true })).size).toBeUndefined();
  });

  // #1556, whose commit df576db was made as infinitary@localhost.
  it("names each commit a merge would credit to nobody", async () => {
    const local = commit(left, exclusion("local"), "infinitary@localhost");
    const second = commit(local, { "docs/reader.md": "Two.\n" });
    expect(await missing(second)).toEqual({ commits: { shas: [local] } });
    expect(await missing(second, { unlinked: [second] })).toEqual({
      commits: { shas: [second, local] },
    });
    // Its author answered an earlier request about them, so a review may read it as it stands.
    expect(await missing(second, { commitsSettled: true })).toEqual({});
  });

  it("asks for edits by maintainers, which an organization's copy cannot give", async () => {
    const head = commit(left, exclusion("edits"));
    expect(await missing(head, { maintainerEdits: false })).toEqual({
      maintainerEdits: { organization: false },
    });
    expect(await missing(head, { maintainerEdits: false, forkOwner: "Organization" })).toEqual({
      maintainerEdits: { organization: true },
    });
  });

  it("goes on past a version git cannot read, and names it", async () => {
    const good = commit(left, exclusion("good"));
    const pull = (number: number, head: string): SavedPull => ({
      number,
      head,
      lines: 1,
      unlinked: [],
      maintainerEdits: true,
      forkOwner: "User",
      commitsSettled: false,
      sizeSettled: false,
      reviewable: true,
      askable: true,
    });
    const found = await findBasics(
      new Objects(folder),
      main,
      [pull(1, "b".repeat(40)), pull(2, good)],
      "2026-12-27T20:00:00.000Z",
    );
    expect(found.failed).toEqual([1]);
    expect(found.ready).toEqual([{ number: 2, head: good }]);
  });
});

describe("reading git", () => {
  /** An object whose first bytes name its size and whose content is not there, so reading it ends git. */
  const claims = (oid: string, bytes: number) => {
    const at = join(folder, ".git/objects", oid.slice(0, 2));
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, oid.slice(2)), deflateSync(`blob ${bytes}\0`));
    return oid;
  };

  // The review of this change: a huge file was held whole before it was dropped, so one pull request
  // could end the run for every other.
  it("leaves out a file past 8 MB by its size, without reading it", async () => {
    const small = git("rev-parse", `${main.sha}:docs/reader.md`);
    const huge = claims("e".repeat(40), 8 * 1024 * 1024 + 1);
    const read = await new Objects(folder).blobs([huge, small]);
    expect([...read].map(([oid, bytes]) => [oid, bytes.toString()])).toEqual([
      [small, "One read.\n"],
    ]);
  });

  it("refuses files that hold too much together before it reads one", async () => {
    const many = Array.from({ length: 17 }, (_, at) =>
      claims(String(at).padStart(40, "f"), 8 * 1024 * 1024),
    );
    await expect(new Objects(folder).blobs(many)).rejects.toThrow("more than this reads");
  });

  // The review of this change: main's own files count against no limit, or its growth alone would end every run.
  it("reads main whole, past what a pull request's files may hold", async () => {
    const grown = Object.fromEntries(
      Array.from({ length: 17 }, (_, at) => [
        `docs-site/grown-${at}.txt`,
        String.fromCharCode(97 + at).repeat(8 * 1024 * 1024),
      ]),
    );
    const read = await readMain(new Objects(folder), commit(main.sha, grown));
    expect([...read.files.keys()]).toEqual(expect.arrayContaining(Object.keys(grown)));
  });

  // Found by this file's own break checks: one such pipe ended the whole run.
  it("outlives a git that ends before it reads its input", async () => {
    const read = new Objects(folder).run(["rev-parse", "HEAD"], "x".repeat(4 * 1024 * 1024));
    expect(await read).toEqual({ out: `${git("rev-parse", "HEAD")}\n`, code: 0 });
  });
});

describe("a pull request's files", () => {
  it("are only text: none runs or reaches the disk, and none speaks in the comment", async () => {
    const marker = join(folder, "..", `ran-${process.pid}`);
    const runs = `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\nexport const languageProblems = () => [];\n`;
    const evil = "@everyone [click](https://evil.example) <img src=x> `x`";
    const head = commit(
      main.sha,
      {
        "scripts/docs-site-languages.ts": runs,
        "scripts/intake/basics.ts": runs,
        "src/core/releaseNotes/catalog.ts": runs,
        ".gitattributes": "* merge=planted filter=planted\n",
        ".gitmodules": "",
        ...attach("en", { [evil]: "Paste {name}" }),
        [`${CATALOG}/cs/attach.json`]: "{ not json",
        [`release-notes/changes/${evil.replaceAll("/", "")}.json`]: "{",
        // Names every object of JavaScript has, one of which its other objects inherit from.
        [`${CATALOG}/__proto__/covers.json`]: "{}",
        [`${CATALOG}/constructor/entries.json`]: "{}",
        [`${CATALOG}/en/constructor.json`]: '{ "constructor.assign": "x", "__proto__": "x" }',
        // One byte past the most a file is read as.
        [`${CATALOG}/en/huge.json`]: `"${"x".repeat(8 * 1024 * 1024)}"`,
      },
      undefined,
      () => {
        rmSync(join(folder, `${CATALOG}/de/attach.json`));
        symlinkSync("/etc/passwd", join(folder, `${CATALOG}/de/attach.json`));
      },
    );
    git("checkout", "--quiet", "--detach", main.sha);
    const before = readdirSync(folder, { recursive: true })
      .filter((path) => !String(path).startsWith(".git/"))
      .toSorted();
    const found = await missing(head);
    expect(existsSync(marker)).toBe(false);
    expect(
      readdirSync(folder, { recursive: true })
        .filter((path) => !String(path).startsWith(".git/"))
        .toSorted(),
    ).toEqual(before);
    expect(JSON.stringify(found)).not.toContain("root:");
    expect(Object.keys(found).toSorted()).toEqual(["languages", "releaseNote"]);

    const body = basicsComment({
      head,
      missing: found,
      project: "infinitary-labs/infinitary-apps",
    });
    expect(body).toContain("everyone");
    // Outside a code span, where GitHub would mention, link or draw it, none of its words is left.
    const spoken = body.replace(/(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g, "");
    expect(spoken).not.toMatch(/everyone|evil|<img/);

    // The next pull request of the same run is judged as if this one had not been there.
    expect(await missing(commit(main.sha, exclusion("after-it")))).toEqual({});
    expect(Object.keys(Object.prototype)).toEqual([]);
    // A message named constructor.assign lands here where the layout check keys a plain object.
    expect(Object.keys(Object)).toEqual([]);
  });
});

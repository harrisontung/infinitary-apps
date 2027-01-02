import { chmodSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { encodeClaudeProjectDir } from "../claude/claudeTranscript";
import { listRecord } from "../homeMove/record";
import { LookThread, recordLooksHere, recordPlaces, type SeenFile } from "./lookThread";

/**
 * A record shaped as a home's: its databases with their sidecars, a task's
 * conversation, cards and evidence beside its temporary and move folders,
 * the device files, a folder outside the record, and a first mate's Claude
 * conversation.
 */
function record(): { userData: string; claudeDir: string } {
  const userData = scratchDir("infinitary-look-thread-home-");
  const claudeDir = scratchDir("infinitary-look-thread-claude-");
  const put = (abs: string, content: string) => {
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  };
  put(join(userData, "firstmate.db"), "SQLite format 3\0");
  put(join(userData, "firstmate.db-wal"), "wal");
  put(join(userData, "firstmate.db-shm"), "shm");
  put(join(userData, "knowledge", "knowledge.db"), "SQLite format 3\0");
  // A log whose database is gone is a file of the record of its own.
  put(join(userData, "knowledge", "old.db-wal"), "orphan");
  put(join(userData, "crewmates", "t1", "transcript.jsonl"), '{"line":1}\n');
  put(join(userData, "crewmates", "t1", "card-bodies", "outcome.html"), "<p>done</p>");
  put(join(userData, "crewmates", "t1", "evidence", "run.log"), "ok\n");
  put(join(userData, "crewmates", "t1", "temp", "scratch.txt"), "this computer's only");
  put(join(userData, "crewmates", "t1", "move", "pack.bin"), "this computer's only");
  put(join(userData, "crewmates", "t1", "evidence", "temp", "kept.txt"), "deeper: in the record");
  put(join(userData, "devices", "devices.json"), "[]\n");
  put(join(userData, "devices", "standbys.json"), "{}\n");
  put(join(userData, "devices", "returning-key.json"), "never leaves");
  put(join(userData, "auth", "token.json"), "this computer's sign-in");
  put(join(userData, "fleet", "personal", "notes.md"), "# notes\n");
  put(
    join(claudeDir, "projects", encodeClaudeProjectDir(join(userData, "firstmate")), "s.jsonl"),
    '{"type":"user"}\n',
  );
  return { userData, claudeDir };
}

const PAGES = ["firstmate.db", "knowledge/knowledge.db"];

describe("the record's thread", () => {
  // The review reason on INF-13481's plan: a file the thread's walk missed
  // would leave a kept copy silently different from the record, so its walk
  // lists what the record walk the full copy and a move use lists.
  it("finds every file of the record that listRecord lists, with the same total size", async () => {
    const { userData, claudeDir } = record();
    const looks = new LookThread(recordPlaces(userData, claudeDir), () => {});
    try {
      const found: string[] = [];
      // With nothing listed yet, a look finds every file of the record as new.
      await looks.look(PAGES, (paths) => found.push(...paths));
      const listed = listRecord(userData, claudeDir, { kinds: false });
      expect(found.sort()).toEqual(
        listed
          .map((entry) => entry.path)
          .filter((path) => !PAGES.includes(path))
          .sort(),
      );
      expect(found).toContain("knowledge/old.db-wal");
      expect(found).toContain("crewmates/t1/evidence/temp/kept.txt");
      expect(found).toContain("claude/1/s.jsonl");
      expect(found).not.toContain("crewmates/t1/temp/scratch.txt");
      expect(await looks.bytes()).toBe(listed.reduce((sum, entry) => sum + entry.size, 0));
    } finally {
      looks.close();
    }
  });

  it("after its listing, a look finds only the files that appeared, changed or went", async () => {
    const { userData, claudeDir } = record();
    const looks = new LookThread(recordPlaces(userData, claudeDir), () => {});
    try {
      // Nine: the two databases whose changes cross as pages are left out, as are their sidecars.
      expect(await looks.list(PAGES)).toBe(9);
      const quiet: string[] = [];
      await looks.look(PAGES, (paths) => quiet.push(...paths));
      expect(quiet).toEqual([]);
      writeFileSync(
        join(userData, "crewmates", "t1", "transcript.jsonl"),
        '{"line":2}\n{"line":3}\n',
      );
      writeFileSync(join(userData, "crewmates", "t1", "card-bodies", "next.html"), "<p>next</p>");
      rmSync(join(userData, "devices", "devices.json"));
      writeFileSync(join(userData, "firstmate.db"), "SQLite format 3\0 and more pages");
      const found: string[] = [];
      await looks.look(PAGES, (paths) => found.push(...paths));
      expect(found.sort()).toEqual([
        "crewmates/t1/card-bodies/next.html",
        "crewmates/t1/transcript.jsonl",
        "devices/devices.json",
      ]);
    } finally {
      looks.close();
    }
  });

  it("does not find again a file the home already sent as it is now, and finds one it sent before a later change", async () => {
    const { userData, claudeDir } = record();
    const looks = new LookThread(recordPlaces(userData, claudeDir), () => {});
    try {
      await looks.list(PAGES);
      const sent = join(userData, "crewmates", "t1", "transcript.jsonl");
      const later = join(userData, "fleet", "personal", "notes.md");
      writeFileSync(sent, '{"line":2}\n');
      utimesSync(sent, 1_700_000_000, 1_700_000_000);
      writeFileSync(later, "# notes\n\nmore\n");
      utimesSync(later, 1_700_000_000, 1_700_000_000);
      looks.seen([
        ["crewmates/t1/transcript.jsonl", { size: 11, mtimeMs: 1_700_000_000_000 }],
        ["fleet/personal/notes.md", { size: 14, mtimeMs: 1_700_000_000_000 }],
      ]);
      writeFileSync(later, "# notes\n\nmore, and more\n");
      const found: string[] = [];
      await looks.look(PAGES, (paths) => found.push(...paths));
      expect(found).toEqual(["fleet/personal/notes.md"]);
    } finally {
      looks.close();
    }
  });

  // Intent: #2900. A folder the walk could not list read as if every file in it was gone.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a folder it cannot list is named, its files stay as they were known, and one really gone is still found",
    async () => {
      const { userData, claudeDir } = record();
      const looks = new LookThread(recordPlaces(userData, claudeDir), () => {});
      const shut = join(userData, "crewmates", "t1", "evidence");
      try {
        await looks.list(PAGES);
        chmodSync(shut, 0o000);
        rmSync(join(userData, "devices", "devices.json"));
        const found: string[] = [];
        expect(await looks.look(PAGES, (paths) => found.push(...paths))).toEqual([
          "crewmates/t1/evidence",
        ]);
        expect(found).toEqual(["devices/devices.json"]);
        chmodSync(shut, 0o700);
        expect(await looks.look(PAGES, (paths) => found.push(...paths))).toEqual([]);
        expect(found).toEqual(["devices/devices.json"]);
        // A file it may not read is named too, its size and time as they were.
        chmodSync(join(userData, "fleet", "personal", "notes.md"), 0o000);
        expect(await looks.look(PAGES, (paths) => found.push(...paths))).toEqual([
          "fleet/personal/notes.md",
        ]);
        expect(found).toEqual(["devices/devices.json"]);
      } finally {
        chmodSync(shut, 0o700);
        looks.close();
      }
    },
  );

  it("answers every order still waiting once it is closed", async () => {
    const { userData, claudeDir } = record();
    const looks = new LookThread(recordPlaces(userData, claudeDir), () => {});
    const listing = looks.list(PAGES);
    looks.close();
    await expect(listing).rejects.toThrow("closed");
    await expect(looks.look(PAGES, () => {})).rejects.toThrow("ended");
  });
});

/**
 * Formal verification, bounded check. The rule, from the goal "a file
 * changed between looks still reaches the copy": after the listing, every
 * file whose size or time differs from what the home last knew of it - the
 * listing's reading, or the reading the home sent it with since - or that
 * appeared or went, is found by the next look, and no other file is; a
 * database whose changes cross as pages is never found.
 */
describe("a look's findings, every case of two files", () => {
  const EARLIER = 1_700_000_000;
  const LATER = 1_700_000_100;
  /** A file's states: gone, and three readings that differ by time, by size, or both from the first. */
  const STATES = [
    null,
    { content: "a", time: EARLIER },
    { content: "a", time: LATER },
    { content: "ab", time: EARLIER },
  ] as const;
  type State = (typeof STATES)[number];
  const facts = (state: State) =>
    state === null ? null : { size: state.content.length, mtimeMs: state.time * 1000 };
  const same = (a: ReturnType<typeof facts>, b: ReturnType<typeof facts>) =>
    a === null || b === null ? a === b : a.size === b.size && a.mtimeMs === b.mtimeMs;

  it("finds exactly the files that differ from what was last known, in all 1,280 cases", () => {
    const { userData, claudeDir } = record();
    const places = recordPlaces(userData, claudeDir);
    const firstFile = {
      path: "crewmates/t1/evidence/run.log",
      abs: join(userData, "crewmates", "t1", "evidence", "run.log"),
    };
    const secondFile = {
      path: "claude/1/s.jsonl",
      abs: join(
        claudeDir,
        "projects",
        encodeClaudeProjectDir(join(userData, "firstmate")),
        "s.jsonl",
      ),
    };
    const pagesDb = join(userData, "firstmate.db");
    const put = (abs: string, state: State) => {
      if (state === null) rmSync(abs, { force: true });
      else {
        writeFileSync(abs, state.content);
        utimesSync(abs, state.time, state.time);
      }
    };
    // Each file: its state at the listing, what the home sent it as since (or nothing), and its state at the look.
    const perFile: { listed: State; sent: State | undefined; now: State }[] = [];
    for (const listed of STATES)
      for (const sent of [undefined, ...STATES])
        for (const now of STATES) perFile.push({ listed, sent, now });
    let cases = 0;
    // The second file never has a sent reading: the rule is per file, and it only checks that one file's case leaves the other's alone.
    for (const first of perFile)
      for (const second of perFile.filter((one) => one.sent === undefined)) {
        const each = [
          { ...first, file: firstFile },
          { ...second, file: secondFile },
        ];
        for (const one of each) put(one.file.abs, one.listed);
        writeFileSync(pagesDb, "before");
        const looks = recordLooksHere(places);
        looks.list(PAGES);
        const seen: SeenFile[] = [];
        for (const one of each)
          if (one.sent !== undefined) seen.push([one.file.path, facts(one.sent)]);
        looks.seen(seen);
        for (const one of each) put(one.file.abs, one.now);
        writeFileSync(pagesDb, "after, longer");
        const expected = each
          .filter(
            (one) => !same(facts(one.sent === undefined ? one.listed : one.sent), facts(one.now)),
          )
          .map((one) => one.file.path);
        expect(looks.look(PAGES).sort(), JSON.stringify(each)).toEqual(expected.sort());
        cases++;
      }
    expect(cases).toBe(1_280);
  });
});

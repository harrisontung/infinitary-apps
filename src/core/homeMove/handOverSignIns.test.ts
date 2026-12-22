import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LINK_ROWS, outside, snapshot, writeFiles } from "../../../tests/helpers/folderTrip";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { HandOverJournal } from "./handOverJournal";
import { handOverForges, handOverWebSignIns } from "./handOverSignIns";

/**
 * Part copies-never-follow-links of the approved structural-cures plan: the
 * sign-ins one half of a computer hands the other are real folders and
 * files. A link at a host's, kept profile's or site record's name is none
 * of them, so it stays where it is and what it points to is never moved.
 */

const journal = (root: string) => new HandOverJournal([], () => {}, join(root, "made-since"));

describe("handing sign-ins over past links", () => {
  it.each(LINK_ROWS.filter(({ plain }) => !plain))(
    "moves a host's real sign-in folder and leaves $row at another host's name",
    ({ plant }) => {
      const root = scratchDir("sign-ins-forges-");
      const outsideDir = outside(root);
      const before = snapshot(outsideDir);
      const from = join(root, "work", "forges");
      writeFiles(join(from, "github.com"), ["sign-in.json"]);
      plant(join(from, "gitlab.com"), outsideDir);
      const to = join(root, "home", "forges");
      mkdirSync(to, { recursive: true });

      const moved = handOverForges(from, to, journal(root));

      expect(moved).toEqual({ moved: ["github.com"], kept: [] });
      expect(snapshot(to)).toEqual({
        "github.com": "folder",
        "github.com/sign-in.json": "file content of sign-in.json\n",
      });
      expect(snapshot(outsideDir)).toEqual(before);
    },
  );

  it.each(LINK_ROWS.filter(({ plain }) => !plain))(
    "moves a real kept profile and its sites' records, leaving $row at a profile's and a record's name",
    ({ plant }) => {
      const root = scratchDir("sign-ins-web-");
      const outsideDir = outside(root);
      const before = snapshot(outsideDir);
      const from = { profiles: join(root, "work", "chromium"), sites: join(root, "work", "sites") };
      const to = { profiles: join(root, "home"), sites: join(root, "home", "sites") };
      writeFiles(join(from.profiles, "task-browser-a1-kept"), ["Cookies"]);
      plant(join(from.profiles, "task-browser-b2-kept"), outsideDir);
      writeFiles(from.sites, ["example.com.json"]);
      plant(join(from.sites, "linked.com.json"), outsideDir);
      mkdirSync(to.sites, { recursive: true });

      const moved = handOverWebSignIns(from, to, journal(root));

      expect(moved).toEqual({ profiles: ["task-browser-a1-kept"], sites: ["example.com.json"] });
      expect(snapshot(outsideDir)).toEqual(before);
    },
  );
});

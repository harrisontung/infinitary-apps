import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ledgerFromReports } from "../scripts/read-ledger.ts";
import { directUnitReach } from "../scripts/unit-reach.ts";

// docs/testing.md, "The split tasks": a split loses no test, so a change to a module that
// besideWindow.ts imported before it split along its owners still selects the window's own test.
const root = resolve(import.meta.dirname, "..");
const READERS = ["src/main/shell.beside.test.ts"];
/** What imports alone select, whatever the committed read ledger holds (docs/testing/import-only-pins.md). */
const noReads = ledgerFromReports([], undefined, () => true, READERS);

describe("the test of the window beside a command", () => {
  it.each([
    "src/core/helper/lock.ts",
    "src/core/secrets/clipboard.ts",
    "src/core/update/homeUpdate.ts",
    "src/shared/secrets.ts",
  ])("stays selected for a change to %s, which only the window's owners import", (file) => {
    expect(directUnitReach([file], READERS, root, "", noReads)).toEqual(READERS);
  });

  it("is not selected for a module neither the window nor its owners import", () => {
    expect(directUnitReach(["src/shared/voice.ts"], READERS, root, "", noReads)).toEqual([]);
  });
});

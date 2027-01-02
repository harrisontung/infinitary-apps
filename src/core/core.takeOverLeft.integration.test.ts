import { afterEach, expect, it, vi } from "vitest";
import { fakeHost } from "../../tests/helpers/bootedCore";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { keepLeftToTell, leftToTell } from "./homeMove/leftToTell";
import { type Core, startCore } from "./index";

vi.mock("./utilityQos", async (importOriginal) =>
  (await import("../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.setConfig({ testTimeout: 60_000 });

let core: Core | undefined;
afterEach(() => core?.dispose());

/**
 * Intent: #2900. The window that asked for a takeover starts over as the new
 * first mate's and never read the answer, so nothing there said which project
 * starts empty or which file did not arrive.
 */
it("the first start after a takeover says once in Activity which project and file it could not bring", async () => {
  process.env.PI_OFFLINE = "1";
  const userDataDir = scratchDir("infinitary-core-take-over-left-");
  keepLeftToTell(userDataDir, {
    tasks: [],
    projects: ["website"],
    unread: { count: 1, paths: ["crewmates/t1/notes.txt"] },
  });
  const said = async () => {
    core = await startCore(fakeHost(userDataDir).host);
    // The note goes once both lines are in Activity.
    await vi.waitFor(async () => expect(await leftToTell(userDataDir)).toEqual([]), 10_000);
    const lines = (await core.dispatch("inf:feed:recent", [])).map((entry) => entry.text);
    await core.dispose();
    core = undefined;
    return lines.filter((line) => /^(Could not clone|Did not arrive)/.test(line));
  };
  const lines = [
    "Could not clone website again, so each starts empty here. Once the place it lives answers, start a task in it and Infinitary fetches it.",
    "Did not arrive: crewmates/t1/notes.txt. Your first mate's earlier computer could not read them, so each is missing here or an older version.",
  ];
  expect((await said()).sort()).toEqual(lines);
  // The next start still shows those lines and adds neither again.
  expect((await said()).sort()).toEqual(lines);
});

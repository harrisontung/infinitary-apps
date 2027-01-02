import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { reportSummary } from "@shared/feed";
import { openDatabase } from "../../src/core/storage/db";
import { KnowledgeStore } from "../../src/core/storage/knowledgeStore";
import { scratchDir } from "../helpers/scratchDirs";
import { launchClaudeCrew } from "./claudeCrew";
import { seedRepo } from "./githubStub";
import { claudeCodeResourcesHome } from "./homeFixtures";
import type { LaunchedApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { seedProject } from "./projectSeed";
import { reportLine, taskKey } from "./rails";
import {
  CLAUDE_HELPER_MARKER,
  CLAUDE_HELPER_SUMMARY,
  claudeCrewHelpers,
  isHelperRequest,
} from "./scenarios/claudeCrewHelpers";

/**
 * Outside request #4018: a helper a Claude crewmate starts works by the rules the crewmate works
 * by (docs/claude-client.md, "What a crewmate's helper is given"). Real: the app, its saved
 * direction and setting, the project's folder and the SDK's own client; the model is the stand-in.
 */

const PROJECT = "meterlab";
const PROJECT_RULE = "Project marker: run the tests with make check.";
const PERSONAL_RULE = "Terminal tone marker: answer in one short paragraph.";
const DIRECTION = "Direction marker: never touch the release branch.";
const TITLE = `count the bolts in ${PROJECT} ${CLAUDE_HELPER_MARKER}`;

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

/** A project with an instruction file, and a standing direction for its work. */
function seededData(): string {
  const userDataDir = scratchDir("infinitary-claude-helpers-");
  const { repoDir } = seedRepo(userDataDir);
  // e2e-fixture: input -- The project's own instruction file, which the crewmate's session reads.
  writeFileSync(join(repoDir, "AGENTS.md"), `${PROJECT_RULE}\n`);
  for (const args of [
    ["add", "AGENTS.md"],
    ["commit", "-m", "docs: how to work here"],
  ])
    execFileSync("git", ["-C", repoDir, ...args], { stdio: "pipe" });
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: "repo-meterlab",
    path: repoDir,
    name: PROJECT,
    delivery: "local-only",
  });
  db.close();
  const now = Date.now();
  const knowledge = KnowledgeStore.open(join(userDataDir, "knowledge"));
  knowledge.saveDirection(
    {
      id: "d:release-branch",
      scope: "repo-meterlab",
      text: DIRECTION,
      origin: "captain-turn",
      revision: 1,
      retired: false,
      createdAt: now,
      updatedAt: now,
    },
    "publish",
    "The captain's words.",
  );
  knowledge.close();
  return userDataDir;
}

test("a Claude crewmate's helper is given the project's file, the person's own, the directions and the consent rules", async () => {
  launched = await launchClaudeCrew({
    userDataDir: seededData(),
    prepareHome: claudeCodeResourcesHome(PERSONAL_RULE, "terminal-rivet-count"),
    scenarios: [claudeCrewHelpers],
  });
  const { page, mockProvider } = launched;
  await page.evaluate(() => window.infinitary.settings.setPersonalResources(true));
  const input = page.getByRole("textbox", { name: "Task prompt" });
  await expect(input).toBeEnabled({ timeout: 30_000 });
  await input.click();
  await input.fill(`${SPAWN_PROMPT_MARKER} ${TITLE}`);
  await input.press("Enter");
  await expect(
    reportLine(page, await taskKey(page, TITLE)).filter({
      hasText: reportSummary(CLAUDE_HELPER_SUMMARY),
    }),
  ).toBeVisible({ timeout: 60_000 });

  const headers = mockProvider?.requestHeaders() ?? [];
  const given = (mockProvider?.requestBodies() ?? []).filter(
    (body, index) =>
      headers[index]?.["user-agent"]?.startsWith("claude-cli/") === true && isHelperRequest(body),
  );
  expect(given.length).toBeGreaterThan(0);
  for (const body of given)
    for (const rule of [
      "You are a helper: a crewmate of Infinitary started you",
      DIRECTION,
      PROJECT_RULE,
      PERSONAL_RULE,
    ])
      expect(body.split(rule).length - 1, rule).toBe(1);
  writeFileSync(test.info().outputPath("helper-requests.json"), JSON.stringify(given, null, 2));
});

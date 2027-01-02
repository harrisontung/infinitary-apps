import { expect, type Page, test } from "@playwright/test";
import { CardDrafts } from "../../src/core/orchestrator/cardDrafts";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { seedRepo } from "./githubStub";
import { type LaunchedApp, launchApp } from "./launch";
import { atRest, resizeWindow } from "./layout";
import { heroShot, regionShot, windowShot } from "./pictures";
import { seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import {
  PARTS_BUILD,
  PARTS_CARD,
  PARTS_LATER_LABEL,
  PARTS_PLAN,
  PLAN_ROW_MARKER,
  PLANNER_BUTTONS,
  planCardRow,
  STEPS_CARD,
  STEPS_PLAN,
} from "./scenarios/planCardRow";
import { shownCard, shownCardFrame, shownEntry } from "./stack";
import { pressKey } from "./windowKeys";

/**
 * The buttons of a plan card (docs/delivery-rigor.md, "A plan card's
 * buttons"). The captain's words: "why this plan doesn't even have a critique
 * button?" and "feels like we have too many variants for how a plan card's
 * buttons are rendered. they should be made consistent!"
 *
 * Every plan card shows the app's four buttons whatever its planner wrote,
 * the settings arrow stands off with its reason where the approval starts no
 * crewmate, and a plan card already up when the app starts is drawn so too,
 * keeping its picks, the settings picked on its approval and its critiqued
 * version.
 *
 * Real: the app, emit_card, the card, its footer, the press, the saved record
 * and the restart. Stand-in: the model (the mock provider), so the planner's
 * own buttons are scripted.
 *
 * Pictures land in SHOT_DIR when it is set, and the release note's hero pair
 * in HERO_DIR.
 */

const SHOTS = process.env.SHOT_DIR;
const HERO = process.env.HERO_DIR;

const apps: LaunchedApp[] = [];
test.afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

const button = (page: Page, name: string) =>
  shownEntry(page).getByRole("button", { name, exact: true });
/** Which of `names` the card's buttons read, in the order they are drawn. */
const row = async (page: Page, names: readonly string[]) =>
  (await shownEntry(page).getByRole("button").allInnerTexts()).flatMap(
    (text) => names.find((name) => text.trim().startsWith(name)) ?? [],
  );

async function launch(userDataDir: string): Promise<LaunchedApp> {
  const app = await launchApp({ withMockProvider: true, scenarios: [planCardRow], userDataDir });
  apps.push(app);
  await resizeWindow(app.app, app.page, { width: 1200, height: 900 });
  return app;
}

/** A home with the plan card `title` up, from its scripted planner. */
async function planUp(plan: string, title: string) {
  const userDataDir = scratchDir("infinitary-plan-card-row-");
  const repo = seedRepo(userDataDir);
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: "repo-harbor",
    path: repo.repoDir,
    name: "harbor",
    setupKind: "clone",
    origin: null,
    runsOn: null,
    delivery: "local-only",
    rigor: "standard",
  });
  db.close();
  const launched = await launch(userDataDir);
  const input = promptInput(launched.page);
  await input.click();
  await input.fill(`${PLAN_ROW_MARKER} ${plan}`);
  await input.press("Enter");
  await expect(shownCard(launched.page, title)).toBeVisible({ timeout: 60_000 });
  return { launched, userDataDir };
}

const openCard = async (page: Page, title: string) =>
  (await page.evaluate(() => window.infinitary.cards.list())).find((card) => card.title === title);

async function expectRow(page: Page, approval: string): Promise<void> {
  const four = [m.cardPlanSaveAndDefer(), m.cardPlanAbandon(), m.cardPlanCritique(), approval];
  await expect.poll(() => row(page, four)).toEqual(four);
  for (const name of four) await expect(button(page, name)).toBeVisible();
  for (const { label } of PLANNER_BUTTONS) await expect(button(page, label)).toHaveCount(0);
}

test("a plan that still asks a question shows the app's four buttons, and one already up is drawn so at the next start, keeping its picks and the settings picked on its approval", async () => {
  test.setTimeout(240_000);
  const { launched, userDataDir } = await planUp(PARTS_PLAN, PARTS_CARD);
  const { app, page } = launched;
  await expectRow(page, m.cardPlanApproveAndBuild());
  const arrow = shownEntry(page).locator("[data-build-menu]");
  await expect(arrow).not.toHaveAttribute("aria-disabled", "true");
  if (SHOTS) await regionShot(shownEntry(page), `${SHOTS}/plan-row-parts.png`);
  if (HERO)
    await heroShot(app, page, {
      region: shownEntry(page),
      name: "plan-cards-share-their-buttons",
      dir: HERO,
    });

  await shownCardFrame(page)
    .getByLabel(PARTS_LATER_LABEL)
    .evaluate((element) => (element as HTMLInputElement).click());
  const before = await openCard(page, PARTS_CARD);
  if (!before) throw new Error("the plan card is not open");
  await expect
    .poll(async () =>
      JSON.stringify(await page.evaluate(() => window.infinitary.cards.drafts?.())).includes(
        "nine",
      ),
    )
    .toBe(true);
  apps.splice(apps.indexOf(launched), 1);
  await launched.close();

  // The card as an earlier version left it, with its planner's buttons and settings picked on its own approval.
  const db = openDatabase(userDataDir);
  const store = new CardStore(db);
  store.upsert({
    ...before,
    actions: PLANNER_BUTTONS.map((each) => (each.default ? { ...each, builds: true } : each)),
  });
  const drafts = new CardDrafts(db, () => {});
  const picked = drafts.change(before.id, {
    since: drafts.of(before.id).revision,
    ...(before.lifecycleId ? { lifecycle: before.lifecycleId } : {}),
    buildSettings: { actionId: "build-it", settings: { priority: "urgent" } },
  });
  expect(picked).not.toHaveProperty("refused");
  db.close();

  const next = await launch(userDataDir);
  await expect(shownCard(next.page, PARTS_CARD)).toBeVisible({ timeout: 60_000 });
  await expectRow(next.page, m.cardPlanApproveAndBuild());
  await expect(shownCardFrame(next.page).getByLabel(PARTS_LATER_LABEL)).toBeChecked();
  await expect(shownEntry(next.page).locator("[data-build-picks] > span")).toHaveText([
    m.uiTaskPriorityUrgent(),
  ]);
  const after = await openCard(next.page, PARTS_CARD);
  expect({ id: after?.id, priority: after?.priority, createdAt: after?.createdAt }).toEqual({
    id: before.id,
    priority: before.priority,
    createdAt: before.createdAt,
  });
  if (SHOTS) await regionShot(shownEntry(next.page), `${SHOTS}/plan-row-redrawn.png`);

  await button(next.page, m.cardPlanApproveAndBuild()).click();
  await expect
    .poll(
      async () =>
        (await next.page.evaluate(() => window.infinitary.tasks.board())).tasks.some(
          (task) => task.title === PARTS_BUILD && task.priority === 0,
        ),
      { timeout: 60_000 },
    )
    .toBe(true);
});

test("a plan of the person's own steps alone shows the same four, its settings arrow off with the reason", async () => {
  test.setTimeout(120_000);
  const { launched } = await planUp(STEPS_PLAN, STEPS_CARD);
  const { page } = launched;
  await expectRow(page, m.cardPlanStartNextStep());
  const arrow = shownEntry(page).locator("[data-build-menu]");
  await expect(arrow).toHaveAttribute("aria-disabled", "true");
  await arrow.hover();
  const label = page.locator("[data-icon-label]");
  await expect(label).toContainText(m.buildMenuOffNoCrewmate());
  await atRest(label);
  // The arrow's words hang below the card, so the picture is of the window.
  if (SHOTS) await windowShot(page, `${SHOTS}/plan-row-steps.png`);
  await arrow.click({ force: true });
  await pressKey(arrow, "ArrowDown");
  await expect(page.getByRole("menu")).toHaveCount(0);

  // The button itself still presses.
  await button(page, m.cardPlanStartNextStep()).click();
  await expect(shownCard(page, STEPS_CARD)).toHaveCount(0);
});

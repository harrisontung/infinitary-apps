import { expect, type Page, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask, type TaskSeed } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { scratchDir } from "../helpers/scratchDirs";
import { waitForFirstmateIdle } from "./crew";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { DISCARD_PROMPT_MARKER, SPAWN_PROMPT_MARKER } from "./mockProvider";
import { promptInput } from "./prompt";
import { expandDock, nowFrame, openRowSummary, taskKey } from "./rails";
import { EMIT_CARDS_PROMPT_MARKER, everyCardKind } from "./scenarios/everyCardKind";
import { focusedRegion, focusOn, pressKey, regionAfter } from "./windowKeys";

/**
 * Issue 2211: the Tasks panel's Working and Queued groups collapse as Backlog
 * and Done do, by press and by keys, and a restart finds them as they were
 * left. Waiting on you never folds (pull request 3037's review).
 *
 * Data: a queued task held until next month, a finished task and a long
 * backlog, seeded; a working task and a task waiting on a card, dispatched
 * through the scripted first mate.
 * Completion: each header's aria-expanded, and its rows leaving and returning;
 * where focus, the scroll and the summary are once a focused header leaves.
 * Platforms: any; no Mac-only part. Shared resources: none beyond the app.
 */

const GROUPS = ["working", "queued"] as const;
const WORKING_ASK = "draft the welcome email";
/** Enough backlog rows that the open list scrolls in an 800 px high window. */
const BACKLOG = Array.from({ length: 30 }, (_, at) => `old-${at + 1}`);

function seeded(): string {
  const userDataDir = scratchDir("infinitary-now-groups-");
  const db = openDatabase(userDataDir);
  let clock = Date.now() - 60 * 60_000;
  const tasks = new TaskService({ db, strict: true, now: () => clock });
  const seed = (value: TaskSeed) => {
    clock += 60_000;
    seedTask(tasks, value);
  };
  seed({
    id: "venue",
    title: "Book the venue for the offsite",
    status: "queued",
    gate: { kind: "at-time", until: Date.now() + 30 * 24 * 60 * 60_000 },
  });
  tasks.create({ id: "invite", title: "Send the invites", prompt: "p", repoId: null });
  tasks.close("invite", { status: "done", reason: "settled", actor: "host" });
  for (const [at, id] of BACKLOG.entries()) {
    const title = `Retire old icon set ${at + 1}`;
    seed({ id, title, status: "queued", startPolicy: "on-request" });
  }
  db.close();
  return userDataDir;
}

async function send(page: Page, text: string): Promise<void> {
  const input = promptInput(page);
  await input.click();
  await input.fill(text);
  await input.press("Enter");
}

test("Working and Queued collapse by press and keys and stay collapsed after a restart; Waiting on you never does", async () => {
  test.setTimeout(240_000);
  const options = {
    userDataDir: seeded(),
    scenarios: [everyCardKind],
    withMockProvider: true,
  };
  let launched = await launchApp(options);
  try {
    let { app, page } = launched;
    const list = () => nowFrame(page);
    const header = (group: string) => list().locator(`[data-now-group-header="${group}"]`);
    const rows = (group: string) => list().locator(`[data-now-group="${group}"] [data-now-row]`);
    const count = (group: string) => list().locator(`[data-now-count="${group}"]`);
    // A press inside the frame: Chromium drops native clicks into a hidden window's frames.
    const press = (group: string) =>
      header(group).evaluate((element) => (element as HTMLElement).click());
    const isOpen = async (group: string) => {
      await expect(header(group)).toHaveAttribute("aria-expanded", "true");
      await expect(rows(group)).toHaveCount(1);
      await expect(count(group)).toHaveText("1");
    };
    const isClosed = async (group: string) => {
      await expect(header(group)).toHaveAttribute("aria-expanded", "false");
      await expect(rows(group)).toHaveCount(0);
      await expect(count(group)).toHaveText("1");
    };

    await test.step("Working and Queued start open; Waiting on you has no fold control", async () => {
      await send(page, `${SPAWN_PROMPT_MARKER} ${WORKING_ASK}`);
      await taskKey(page, WORKING_ASK);
      await waitForFirstmateIdle(page);
      await expandDock(page, "now");
      await send(page, `${SPAWN_PROMPT_MARKER} ${EMIT_CARDS_PROMPT_MARKER}`);
      await expect(rows("waiting")).toHaveCount(1, { timeout: 30_000 });
      await waitForFirstmateIdle(page);
      for (const group of GROUPS) await isOpen(group);
      await expect(header("waiting")).not.toHaveAttribute("aria-expanded", /./);
      await expect(count("waiting")).toHaveCount(0);
    });

    await test.step("a press collapses each to its count, and another opens it", async () => {
      for (const group of GROUPS) {
        await press(group);
        await isClosed(group);
        await press(group);
        await isOpen(group);
      }
    });

    await test.step("by keys: ← collapses from the header, → and Enter open, and Enter collapses", async () => {
      await promptInput(page).click();
      let region = await focusedRegion(page);
      while (region !== "panel:now") region = await regionAfter(app, page, region, "F6");
      const focused = (group: string) => list().locator(`[data-now-group-header="${group}"]:focus`);
      for (const group of GROUPS) {
        await focusOn(header(group));
        await page.keyboard.press("ArrowLeft");
        await isClosed(group);
        await page.keyboard.press("ArrowRight");
        await isOpen(group);
        await page.keyboard.press("Enter");
        await isClosed(group);
        await expect(focused(group)).toHaveCount(1);
        await page.keyboard.press("Enter");
        await isOpen(group);
      }
      await pressKey(header("queued"), "ArrowUp");
      await expect(rows("working").first()).toBeFocused();
      await page.keyboard.press("ArrowLeft");
      await expect(focused("working")).toHaveCount(1);
    });

    await test.step("a search lists the rows of collapsed groups, and leaves them collapsed", async () => {
      for (const group of GROUPS) await press(group);
      await page
        .locator('[data-side-panel="now"]')
        .getByRole("button", { name: "Search tasks" })
        .click();
      const query = list().locator("[data-now-query]");
      await query.fill("venue");
      await expect(rows("queued")).toHaveCount(1);
      await query.fill("");
      for (const group of GROUPS) await isClosed(group);
    });

    const summary = () => openRowSummary(page);
    const inList = () => list().locator("[data-now-nav]:focus");
    const pin = (ids: readonly string[], pinned: boolean) =>
      page.evaluate(
        async ([taskIds, on]) => {
          for (const id of taskIds) await window.infinitary.task.pin(id, on);
        },
        [ids, pinned] as const,
      );

    await test.step("a pointer-focused Working that empties leaves the scroll where it was", async () => {
      await press("backlog");
      await expect(rows("backlog")).toHaveCount(BACKLOG.length);
      const restore = await resizeWindow(app, page, { width: 1280, height: 800 });
      await focusOn(header("working"), { focusVisible: false, preventScroll: true });
      // The panel's body scrolls, not the frame inside it.
      const scroller = page.locator('[data-side-panel="now"] [data-side-panel-body]');
      const fromBottom = () =>
        scroller.evaluate((body) =>
          Math.round(body.scrollHeight - body.clientHeight - body.scrollTop),
        );
      await scroller.evaluate((body) => {
        body.scrollTop = body.scrollHeight;
      });
      expect(await scroller.evaluate((body) => body.scrollTop)).toBeGreaterThan(0);
      await expect.poll(fromBottom).toBe(0);
      // Sent from the window's own page, so focus stays on the header.
      await page.evaluate(
        (text) => window.infinitary.conversation.send(text),
        `${DISCARD_PROMPT_MARKER}${WORKING_ASK}`,
      );
      await expect(header("working")).toHaveCount(0, { timeout: 30_000 });
      await expect(inList()).toHaveCount(1);
      await expect.poll(fromBottom).toBe(0);
      await waitForFirstmateIdle(page);
      await resizeWindow(app, page, restore);
      await press("backlog");
    });

    await test.step("Backlog and Done that empty under keyboard focus hand it on, and open no summary", async () => {
      // A pinned task lists in Pinned alone, so pinning a group's last task empties it.
      for (const [group, ids] of [
        ["backlog", BACKLOG],
        ["landed", ["invite"]],
      ] as const) {
        await focusOn(header(group), { focusVisible: true });
        await pin(ids, true);
        await expect(header(group)).toHaveCount(0);
        await expect(inList()).toHaveCount(1);
        // A summary opens a beat after focus: one more pin, listed, gives it
        // that time and leaves the focused row where it is.
        await pin(["venue"], true);
        await expect(list().locator('[data-now-group="pinned"] [data-now-row]')).toHaveCount(
          ids.length + 1,
        );
        await expect(summary()).toHaveCount(0);
        await pin([...ids, "venue"], false);
        await expect(header(group)).toHaveCount(1);
      }
    });

    await test.step("a restart keeps what was folded, and then what was opened again", async () => {
      const restart = async () => {
        await launched.close();
        launched = await launchApp(options);
        ({ app, page } = launched);
        await expandDock(page, "now");
      };
      await restart();
      await isClosed("queued");
      await press("queued");
      await isOpen("queued");
      await restart();
      await isOpen("queued");
      await expect(header("backlog")).toHaveAttribute("aria-expanded", "false");
    });
  } finally {
    await launched.close();
  }
});

import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { ACTIONS } from "../../src/shared/actions";
import * as m from "../../src/shared/i18n/messages.generated";
import { launchApp } from "./launch";
import { heroShot, regionShot } from "./pictures";
import { feedLine } from "./rails";
import { settingRow } from "./settings";

// Intent: INF-16678's approved plan, part runbook-rules - turning a runbook on brings the automation
// rules its folder holds, Pause holds across restarts, and turning it off removes them. The Heartbeat
// runbook's own rule is the built-in one this journey reads, through the real switch, core and scheduler.

async function openTab(page: Page, tab: string) {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("tab", { name: tab, exact: true }).click();
}

async function setHeartbeat(page: Page, on: boolean) {
  await openTab(page, "Runbooks");
  const control = settingRow(page, "runbook-heartbeat").getByRole("switch");
  await control.click();
  await expect(control).toHaveAttribute("aria-checked", on ? "true" : "false");
  await page.keyboard.press("Escape");
  await expect(
    feedLine(page, ACTIONS.runbook.done({ name: "Heartbeat", enabled: on })),
  ).toBeVisible();
}

test("a runbook's rule comes with its switch, stays paused across a restart and goes when it is off", async () => {
  let at = await launchApp({ withMockProvider: true });
  const { userDataDir, homeDir } = at;
  try {
    await setHeartbeat(at.page, true);
    await openTab(at.page, "Automation");
    const row = at.page.locator('[data-automation-row="heartbeat"]');
    await expect(row).toHaveCount(1);
    await row.getByRole("button").click();
    await expect(at.page.locator("[data-automation-brought]")).toHaveText(
      m.settingsAutomationBroughtNote({ runbook: "Heartbeat" }),
    );
    const comesWith = m.settingsAutomationComesWith({ runbook: "Heartbeat" });
    await expect(row.getByRole("button")).toHaveAccessibleName(`Heartbeat, ${comesWith}`);
    const evidence =
      test.info().repeatEachIndex === 0 ? process.env.INFINITARY_TASK_EVIDENCE_DIR : undefined;
    if (evidence) {
      const tab = at.page.locator('[data-settings-section="automation"]');
      // The row says which runbook it comes with while the pointer rests on it.
      const rest = async () => {
        await at.page.mouse.move(0, 0);
        await row.getByRole("button").hover();
        await expect(at.page.locator("[data-icon-label]")).toContainText(comesWith);
      };
      await rest();
      await regionShot(tab, join(evidence, "automation-heartbeat-after.png"));
      await heroShot(at.app, at.page, { region: tab, name: "runbook-rules", ready: rest });
    }
    const rules = await at.page.evaluate(() => window.infinitary.automation.list());
    const heartbeat = rules.rules.find((rule) => rule.id === "heartbeat");
    expect(heartbeat?.state).toBe("enabled");
    expect(heartbeat?.spec).toEqual({ kind: "every", minutes: 55 });
    await at.page.evaluate(() => window.infinitary.automation.setState("heartbeat", "pause"));
    await at.page.keyboard.press("Escape");
    await at.close();

    at = await launchApp({ withMockProvider: true, userDataDir, homeDir });
    const after = await at.page.evaluate(() => window.infinitary.automation.list());
    expect(after.rules.filter((rule) => rule.id === "heartbeat").map((rule) => rule.state)).toEqual(
      ["paused"],
    );

    await setHeartbeat(at.page, false);
    const off = await at.page.evaluate(() => window.infinitary.automation.list());
    expect(off.rules.some((rule) => rule.id === "heartbeat")).toBe(false);
  } finally {
    await at.close();
  }
});

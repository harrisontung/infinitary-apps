import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { RELAY_NAME, STORE_PAGE } from "../../src/shared/ownChrome/wire";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { settingsSection } from "./settings";
import { focusOn, pressKey, pressWindowKey, typeInto } from "./windowKeys";

/**
 * Settings' Your own Chrome (docs/task-browser.md, "The person's own
 * Chrome"), all from the keyboard: the switch asks first and Not now changes
 * nothing, Add to Chrome opens the extension's page in Chrome and leaves the
 * app for it to find, what narrows the setting is saved as it is pressed, an
 * organization's no beats the switch while it stands, and turning it off
 * leaves nothing in Chrome's folder.
 * A program in Chrome's place writes down what it was started with, and the
 * folder Chrome looks in is this run's own: the computer's Chrome is never
 * touched. What the extension and the app then do together is
 * src/main/host/ownChrome/ownChrome.integration.test.ts's.
 */

const SITE = "harbor-bank.example";

/** The files under a folder whose names say they are the app's registration with Chrome. */
const registered = (folder: string) =>
  readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((file) =>
    file.endsWith(`${RELAY_NAME}.json`),
  );

test("the person's own Chrome is turned on with consent, narrowed, held by the organization and turned off by keys", async () => {
  test.skip(process.platform === "win32", "Windows keeps the registration in the real registry");
  const home = scratchDir("infinitary-own-chrome-home-");
  const policyDir = scratchDir("infinitary-policy-");
  const program = join(home, "chrome");
  const started = join(home, "started.txt");
  // e2e-fixture: input -- the program that stands in for the person's Chrome
  writeFileSync(program, `#!/bin/sh\necho "$@" >> "${started}"\n`);
  // e2e-fixture: input -- the same program, made one the app can start
  chmodSync(program, 0o755);
  const launched = await launchApp({
    env: {
      INFINITARY_OWN_CHROME_PROGRAM: program,
      INFINITARY_OWN_CHROME_HOME: home,
      INFINITARY_MANAGED_POLICY_DIR: policyDir,
    },
  });
  try {
    const { page } = launched;
    await pressWindowKey(launched.app, ",", ["meta"]);
    await pressKey(page.getByRole("tab", { name: "Integrations", exact: true }), "Enter");
    const box = settingsSection(page, "integrations").locator("[data-own-chrome]");
    const use = box.getByRole("switch", { name: m.settingsOwnChromeUse(), exact: true });
    const status = box.locator("[data-own-chrome-status]");
    const dialog = page.getByRole("dialog");
    const view = () =>
      page.evaluate(async () => (await window.infinitary.browser.ownChrome()).computers[0]?.view);

    await test.step("the switch asks first, and Escape changes nothing", async () => {
      await expect(use).not.toBeChecked();
      await pressKey(use, "Space");
      await expect(dialog).toContainText(m.settingsOwnChromeReachesText());
      await expect(dialog).toContainText(m.settingsOwnChromeCannotHoldText());
      await expect(
        dialog.getByRole("button", { name: m.uiConsentNotNow(), exact: true }),
      ).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(use).not.toBeChecked();
      expect(await view()).toMatchObject({ on: false });
      expect(registered(home)).toEqual([]);
      expect(existsSync(started)).toBe(false);
    });

    await test.step("Add to Chrome opens the extension's page and waits for it", async () => {
      await pressKey(use, "Space");
      await pressKey(
        dialog.getByRole("button", { name: m.settingsOwnChromeAdd(), exact: true }),
        "Enter",
      );
      await expect(dialog).toHaveCount(0);
      await expect(use).toBeChecked();
      await expect(status).toContainText(m.settingsOwnChromeWaiting());
      await expect
        .poll(() => (existsSync(started) ? readFileSync(started, "utf8").trim() : ""))
        .toBe(STORE_PAGE);
      expect(registered(home)).toHaveLength(1);
    });

    await test.step("a site that asks first and the tabs' place are saved as they are chosen", async () => {
      const chip = box.locator("[data-own-chrome-add-site]");
      await pressKey(chip, "Enter");
      const field = box.getByRole("textbox", { name: m.settingsOwnChromeAddSite(), exact: true });
      await expect(field).toBeFocused();
      await typeInto(field, `https://${SITE}/accounts`);
      await pressKey(field, "Enter");
      await expect(box.locator(`[data-own-chrome-site="${SITE}"]`)).toBeVisible();
      await expect(chip).toBeFocused();
      const tabs = box.locator("[data-own-chrome-tabs]");
      await tabs.selectOption("window");
      await expect.poll(view).toMatchObject({ on: true, asksFirst: [SITE], tabs: "window" });
    });

    await test.step("the organization's no beats the switch for as long as it stands", async () => {
      const file = join(policyDir, "managed-policy.json");
      writeFileSync(file, JSON.stringify({ disableOwnChrome: true }));
      await expect(status).toHaveText(m.settingsOwnChromeOrganization());
      await expect(use).not.toBeChecked();
      await expect(box.locator("[data-own-chrome-tabs]")).toHaveCount(0);
      const made = await page.evaluate(() =>
        window.infinitary.browser.changeOwnChrome({ kind: "on" }),
      );
      expect(made.ok).toBe(false);
      rmSync(file);
      await expect(use).toBeChecked();
      await expect.poll(view).toMatchObject({ asksFirst: [SITE], tabs: "window" });
    });

    await test.step("turning it off leaves nothing for Chrome to find", async () => {
      await focusOn(use);
      await pressKey(use, "Space");
      await expect(use).not.toBeChecked();
      await expect.poll(view).toMatchObject({ on: false });
      await expect.poll(() => registered(home)).toEqual([]);
    });
  } finally {
    await launched.close();
  }
});

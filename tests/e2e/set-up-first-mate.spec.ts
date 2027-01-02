import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import electronPath from "electron";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { BOOT_CLOSED_EXIT, BOOT_FOR_WINDOW } from "../../src/shared/bootOptions";
import * as m from "../../src/shared/i18n/messages.generated";
import { claimedPort } from "../helpers/claimedPort";
import { scratchDir } from "../helpers/scratchDirs";
import { SSH_SERVER_AVAILABLE, type SshServer, startSshServer } from "../helpers/sshServer";
import { standInFirstmate } from "../helpers/standInFirstmate";
import { BUILDER } from "./deviceFixtures";
import { builtAppDir, hermeticEnv, type LaunchedApp, launchApp } from "./launch";
import { mockProviderOverrideModelsJson } from "./mockModels";
import { promptInput } from "./prompt";
import { joinByLink } from "./replacedPage";
import { shownCard } from "./stack";
import {
  pressKey,
  pressWindowKey,
  typeInto,
  untilFocused,
  untilWindowCommands,
} from "./windowKeys";

/**
 * Setting up a new first mate on another computer from a window that
 * already shows one, by keys alone (docs/first-launch.md, "Setting it up
 * from here"): SSH runs from this computer, whichever first mate the window
 * shows, and the one shown goes on. A throwaway SSH server on loopback is
 * the other computer, with an account folder of its own; the copy sent
 * there is a stand-in that records its `start-at-boot`, and the journey
 * then starts the built app on that account's data folder, as the real
 * copy's agent would.
 */

/** A provider a key signs in, which the stand-in provider answers for. */
const KEY_PROVIDER = "xai";

const JOINS = { INFINITARY_JOINS_FROM_ANOTHER_MAC: "1" };

/** A card on a first mate's stage, so its window is told apart and its first mate counts as used. */
function used(title: string): string {
  const dir = scratchDir("set-up-first-mate-");
  const db = openDatabase(dir);
  new CardStore(db).upsert({
    id: "card-seeded",
    author: "firstmate",
    priority: 50,
    meta: "harbour",
    status: "ready",
    createdAt: Date.now(),
    title,
    body: "<p>Ready when you are.</p>",
    actions: [],
  });
  db.close();
  return dir;
}

/** The computer named Studio: an account with no first mate, and the copy this computer sends it. */
async function studio(sshd: SshServer) {
  const there = scratchDir("set-up-first-mate-there-");
  const data = join(there, "data");
  const record = join(scratchDir("set-up-first-mate-record-"), "started");
  const ssh = sshd.ssh({
    remote: {
      HOME: there,
      CFFIXED_USER_HOME: there,
      INFINITARY_USER_DATA_DIR: data,
      INFINITARY_HELPER_DATA_DIR: join(there, "work"),
      INFINITARY_DEVICE_NAME: "Studio",
    },
    elsewhere: true,
  });
  return {
    env: {
      INFINITARY_SSH: ssh.program,
      INFINITARY_APP_BUNDLE: standInFirstmate(record, BUILDER.uid),
      INFINITARY_FAR_CONNECTION_PORT: String(await claimedPort()),
    },
    started: () => existsSync(record),
    /** Starts the first mate there, as the copy sent would; a key it is given goes to the stand-in provider. */
    opens: () =>
      launchApp({
        userDataDir: data,
        withMockProvider: true,
        modelsJson: (port) => mockProviderOverrideModelsJson(port, KEY_PROVIDER),
        env: { INFINITARY_DEVICE_NAME: "Studio", ...JOINS },
      }),
  };
}

const topLine = (page: Page) => page.locator("[data-first-mate-switcher]");

/** The top line names the first mate shown; its words change once the window keeps several. */
async function shows(page: Page, name: string): Promise<void> {
  const one = m.devicesFirstMatesMenuNamed({ name });
  const several = m.devicesFirstMatesSwitchNamed({ name });
  await expect(topLine(page)).toHaveAccessibleName(new RegExp(`^(${one}|${several})$`), {
    timeout: 60_000,
  });
}

/** Opens the menu at the top by its key and walks to the item named. */
async function menuItem(app: ElectronApplication, page: Page, name: string | RegExp) {
  await untilWindowCommands(page, 30_000);
  await pressWindowKey(app, "i", ["meta"]);
  const menu = page.getByRole("menu", { name: m.devicesFirstMatesMenu() });
  await expect(menu).toBeVisible();
  const item = menu.getByRole("menuitemradio", { name }).or(menu.getByRole("menuitem", { name }));
  for (
    let step = 0;
    step < 6 && !(await item.evaluate((node) => node === document.activeElement));
    step++
  )
    await page.keyboard.press("ArrowDown");
  await expect(item).toBeFocused();
  return item;
}

const SET_UP = new RegExp(`^${m.devicesFirstMatesSetUp()}`);

/** Types the address into the form whose field holds focus, and says yes to its key line. */
async function setUp(page: Page, sshd: SshServer): Promise<void> {
  const field = page.locator("#home-address");
  await untilFocused(field);
  await typeInto(field, sshd.address);
  await page.keyboard.press("Tab");
  await typeInto(page.locator("#home-port"), String(sshd.port));
  await page.keyboard.press("Enter");
  const key = page.locator("[data-home-key]");
  await expect(key.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  await pressKey(key.getByRole("button", { name: m.devicesJoinKeyYes() }), "Enter");
  await expect(page.locator('[data-home-steps="connect"]')).toBeVisible({ timeout: 60_000 });
}

async function closeSettings(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-settings-column]")).toHaveCount(0);
}

/** The menu's line for the setup, read with the menu closed again after. */
async function lineSays(app: ElectronApplication, page: Page, words: string): Promise<void> {
  await expect(await menuItem(app, page, SET_UP)).toContainText(words, { timeout: 60_000 });
  await page.keyboard.press("Escape");
}

test("from a window that controls another first mate, a new one is set up while that one works", async () => {
  test.skip(!SSH_SERVER_AVAILABLE, "needs the system's own SSH server and client");
  test.setTimeout(300_000);
  const pro = await launchApp({
    userDataDir: used("Chart the harbour"),
    withMockProvider: true,
    env: { INFINITARY_DEVICE_NAME: "MacBook Pro", ...JOINS },
  });
  const sshd = await startSshServer();
  sshd.knownHosts("unknown");
  const there = await studio(sshd);
  const open: LaunchedApp[] = [];
  try {
    const air = await launchApp({ env: { INFINITARY_DEVICE_NAME: "MacBook Air", ...there.env } });
    open.push(air);
    const { app, page } = air;
    const { link } = await pro.page.evaluate(() =>
      window.infinitary.devices.invite({ kind: "mac" }),
    );
    await joinByLink(page, link);
    await shows(page, "MacBook Pro");
    await expect(shownCard(page, "Chart the harbour")).toBeVisible({ timeout: 30_000 });

    await menuItem(app, page, SET_UP);
    await page.keyboard.press("Enter");
    await setUp(page, sshd);
    expect(there.started()).toBe(true);

    await test.step("it goes on with Settings closed, and its end leaves the shown one", async () => {
      await closeSettings(page);
      await expect(shownCard(page, "Chart the harbour")).toBeVisible();
      await lineSays(app, page, m.devicesHomeLineStep({ step: m.devicesHomeStepConnect() }));
      open.push(await there.opens());
      await lineSays(app, page, m.devicesHomeLineReady({ computer: "Studio" }));
      await shows(page, "MacBook Pro");
      await expect(shownCard(page, "Chart the harbour")).toBeVisible();
    });

    await test.step("Stay keeps the shown one, and the menu lists the new one", async () => {
      await menuItem(app, page, SET_UP);
      await page.keyboard.press("Enter");
      const stay = page.locator("[data-home-stay]");
      await expect(stay).toHaveText(m.devicesHomeStayOn({ name: "MacBook Pro" }));
      await pressKey(stay, "Enter");
      await expect(page.locator("[data-home-at]")).toHaveCount(0);
      await closeSettings(page);
      await shows(page, "MacBook Pro");
      await expect(await menuItem(app, page, /^Studio/)).toContainText(
        m.devicesFirstMatesNeedsSubscription(),
        { timeout: 60_000 },
      );
    });

    await test.step("picked, it signs in at its own welcome, and the first one still answers", async () => {
      await page.keyboard.press("Enter");
      await shows(page, "Studio");
      const gate = page.locator('[data-first-run-gate="open"]');
      await pressKey(gate.locator(`[data-connect-provider="${KEY_PROVIDER}"]`), "Enter");
      await pressKey(
        gate.locator("[data-connect-method]").getByRole("button", { name: "API key" }),
        "Enter",
      );
      const aside = gate.locator("[data-connect-aside]");
      await typeInto(aside.locator("input[type='password']"), "xai-set-up-first-mate");
      await page.keyboard.press("Enter");
      await expect(gate).toHaveCount(0, { timeout: 30_000 });
      await expect(promptInput(page)).toBeEnabled();
      await expect(await menuItem(app, page, /^MacBook Pro/)).toContainText(
        m.devicesFirstMatesAnswers(),
        { timeout: 60_000 },
      );
      await page.keyboard.press("Enter");
      await shows(page, "MacBook Pro");
      await expect(shownCard(page, "Chart the harbour")).toBeVisible({ timeout: 30_000 });
      const signedIn = await menuItem(app, page, /^Studio/);
      await expect(signedIn).toContainText(m.devicesFirstMatesAnswers(), { timeout: 60_000 });
      await expect(signedIn).not.toContainText(m.devicesFirstMatesNeedsSubscription());
    });
  } finally {
    for (const app of open) await app.close();
    await sshd.stop();
    await pro.close();
  }
});

test("from a window on its own first mate, the setup survives a reload and waits for a press to show", async () => {
  test.skip(!SSH_SERVER_AVAILABLE, "needs the system's own SSH server and client");
  test.setTimeout(300_000);
  const sshd = await startSshServer();
  sshd.knownHosts("unknown");
  const there = await studio(sshd);
  const open: LaunchedApp[] = [];
  try {
    const mini = await launchApp({
      userDataDir: used("Paint the boathouse"),
      env: { INFINITARY_DEVICE_NAME: "Mac mini", ...there.env },
    });
    open.push(mini);
    const { app, page } = mini;
    await shows(page, "Mac mini");
    await menuItem(app, page, m.devicesFirstMatesManage());
    await page.keyboard.press("Enter");
    await pressKey(page.locator("[data-set-up-first-mate]"), "Enter");
    await setUp(page, sshd);

    await page.reload();
    await expect(shownCard(page, "Paint the boathouse")).toBeVisible({ timeout: 30_000 });
    await lineSays(app, page, m.devicesHomeLineStep({ step: m.devicesHomeStepConnect() }));
    await menuItem(app, page, SET_UP);
    await page.keyboard.press("Enter");
    await expect(page.locator('[data-home-steps="connect"]')).toBeVisible();

    open.push(await there.opens());
    const show = page.locator("[data-home-show]");
    await expect(show).toBeFocused({ timeout: 60_000 });
    await expect(page.locator("[data-home-stay]")).toHaveText(
      m.devicesHomeStayOn({ name: "Mac mini" }),
    );
    await page.keyboard.press("Enter");
    await shows(page, "Studio");
    await expect(page.locator('[data-first-run-gate="open"]')).toBeVisible({ timeout: 30_000 });

    // Its own first mate kept running: the menu shows it again.
    await menuItem(app, page, /^Mac mini/);
    await page.keyboard.press("Enter");
    await expect(shownCard(page, "Paint the boathouse")).toBeVisible({ timeout: 30_000 });
  } finally {
    for (const app of open) await app.close();
    await sshd.stop();
  }
});

test("a computer whose organization closes connections writes and starts nothing for a window elsewhere", async () => {
  const policy = scratchDir("set-up-first-mate-policy-");
  writeFileSync(
    join(policy, "managed-policy.json"),
    JSON.stringify({ allowRemoteAccess: ["phones"] }),
  );
  const home = scratchDir("set-up-first-mate-home-");
  const asked = spawnSync(
    electronPath as unknown as string,
    [builtAppDir(), "start-at-boot", BOOT_FOR_WINDOW],
    {
      encoding: "utf8",
      timeout: 60_000,
      env: {
        ...hermeticEnv({
          userDataDir: join(home, "data"),
          homeDir: home,
          loopbackPort: String(await claimedPort()),
        }),
        INFINITARY_MANAGED_POLICY_DIR: policy,
        // Should it go on, no real service manager hears of it.
        INFINITARY_LAUNCHCTL: "/usr/bin/false",
        INFINITARY_SYSTEMCTL: "/usr/bin/false",
        INFINITARY_LOGINCTL: "/usr/bin/false",
      },
    },
  );
  expect(asked.status, asked.stderr).toBe(BOOT_CLOSED_EXIT);
  expect(asked.stderr).toContain(m.settingsPolicyRemoteKindPhones());
  expect(existsSync(join(home, "Library", "LaunchAgents"))).toBe(false);
  expect(existsSync(join(home, ".config", "systemd"))).toBe(false);
});

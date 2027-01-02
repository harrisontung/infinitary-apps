import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type ElectronApplication, expect, test } from "@playwright/test";
import { RUN_MARKER, RunMarkerSchema } from "../../src/main/runCommand";
import { runLabelOf } from "../../src/shared/codeNames";
import { scratchDir } from "../helpers/scratchDirs";
import { bubbleWords, yourBubble } from "./lastTurn";
import { type LaunchedApp, launchApp } from "./launch";
import { promptInput } from "./prompt";
import { type ServiceManagerStandIn, serviceManagerStandIn } from "./serviceManagerStandIn";

/**
 * The window opens ready to type (docs/keyboard.md, "Where focus lands";
 * docs/composer.md, "At launch"): on a cold launch, where the window starts
 * the first mate's command itself and the first mate is not ready yet, the
 * main message is enabled and holds the keys as soon as the window is there,
 * with no click, under a new profile's Vim keys; letters typed then are
 * words, never a command, and a send pressed before the first mate is ready
 * goes once it is. Completion is the screen: the field's state and words,
 * and the sent message drawn above the input.
 */

let launched: LaunchedApp | undefined;
let standIn: ServiceManagerStandIn | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  standIn?.stopAll();
  standIn = undefined;
});

/** Types keys through the window's own input path, as the keyboard does: down, the character, up. */
async function typeAtWindow(app: ElectronApplication, keys: readonly string[]): Promise<void> {
  for (const keyCode of keys) {
    await app.evaluate(({ BrowserWindow }, key) => {
      const windows = BrowserWindow.getAllWindows();
      const contents = (
        windows.find((win) => win.webContents.getURL().startsWith("file:")) ?? windows[0]
      )?.webContents;
      if (!contents) throw new Error("App window missing");
      contents.sendInputEvent({ type: "keyDown", keyCode: key });
      if (key.length === 1) contents.sendInputEvent({ type: "char", keyCode: key });
      contents.sendInputEvent({ type: "keyUp", keyCode: key });
    }, keyCode);
  }
}

test("a cold launch takes the first letters in the main message, and sends them once the first mate is ready", async () => {
  const homeDir = scratchDir("infinitary-type-at-launch-home-");
  standIn = serviceManagerStandIn(homeDir);
  launched = await launchApp({
    homeDir,
    withMockProvider: true,
    // The keys a new profile starts on, where g then s is Go to Settings while not typing.
    keys: "new-profile",
    env: { ...standIn.env, INFINITARY_WINDOW_STARTS_RUN: "1" },
  });
  const { app, page } = launched;
  const prompt = promptInput(page);

  await test.step("the main message is enabled and focused the moment the window is there", async () => {
    // Read once, never waited for: a field that opens only once the first
    // mate answers, or that takes focus later, is the failure.
    const state = await prompt.evaluate((field: HTMLTextAreaElement) => ({
      enabled: !field.disabled,
      focused: field.ownerDocument.activeElement === field,
    }));
    expect(state).toEqual({ enabled: true, focused: true });
  });

  await test.step("g and s typed at once are words, and Enter sends them once the first mate is ready", async () => {
    await typeAtWindow(app, ["g", "s"]);
    await expect(prompt).toHaveValue("gs");
    await expect(page.getByRole("tab", { name: "General", exact: true })).toHaveCount(0);
    await typeAtWindow(app, ["Enter"]);
    await expect(bubbleWords(yourBubble(page))).toHaveText("gs", { timeout: 30_000 });
    await expect(prompt).toHaveValue("");
  });
});

test("a message sent at launch goes once the first mate is ready, though its start outlasted the window's wait", async () => {
  test.setTimeout(180_000);
  const label = runLabelOf("dev");
  const homeDir = scratchDir("infinitary-type-at-launch-slow-home-");
  const userDataDir = scratchDir("infinitary-type-at-launch-slow-");
  const manager = serviceManagerStandIn(homeDir);
  standIn = manager;
  // Holds the run from the moment it notes its first step, before its door opens.
  const held = (async () => {
    const marker = join(userDataDir, RUN_MARKER);
    for (const until = Date.now() + 60_000; Date.now() < until; ) {
      const pid = manager.runs(label).at(-1);
      const noted = existsSync(marker)
        ? RunMarkerSchema.safeParse(JSON.parse(readFileSync(marker, "utf8")))
        : null;
      if (pid !== undefined && noted?.success && noted.data.pid === pid && noted.data.progress) {
        expect(await manager.signal(label, "SIGSTOP", pid)).toBe("sent");
        return pid;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("the run never noted its start");
  })();
  const launching = launchApp({
    homeDir,
    userDataDir,
    withMockProvider: true,
    keys: "new-profile",
    env: { ...manager.env, INFINITARY_WINDOW_STARTS_RUN: "1" },
  });
  const [pid, opened] = await Promise.all([held, launching]);
  launched = opened;
  const { app, page } = opened;
  const prompt = promptInput(page);
  const notice = page.locator("[data-command-stopped]");

  await test.step("Enter pressed while the run is held keeps the words", async () => {
    await typeAtWindow(app, ["g", "s", "Enter"]);
    await expect(prompt).toHaveValue("gs");
  });

  await test.step("the start notice goes up once the window's wait is over, with nothing sent", async () => {
    await expect(notice).toHaveAttribute("data-command-stopped", "waiting", { timeout: 30_000 });
    await expect(prompt).toHaveValue("gs");
    await expect(yourBubble(page)).toHaveCount(0);
  });

  await test.step("the run goes on, and the message goes once, with no second Enter", async () => {
    expect(await manager.signal(label, "SIGCONT", pid)).toBe("sent");
    await expect(notice).toHaveCount(0, { timeout: 60_000 });
    await expect(bubbleWords(yourBubble(page))).toHaveText("gs", { timeout: 30_000 });
    await expect(prompt).toHaveValue("");
    await expect(prompt).toBeFocused();
    const { rounds } = await page.evaluate(() =>
      window.infinitary.conversation.thread({ limit: 10 }),
    );
    expect(rounds).toHaveLength(1);
  });
});

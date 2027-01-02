import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { CARD_OVERLAY_ATTRIBUTE } from "@shared/cardOverlay";
import * as m from "@shared/i18n/messages.generated";
import { CONTRACT_CHANGES } from "../../src/core/connection/contractChanges";
import { shellWord } from "../../src/core/devices/joinCommand";
import { joinHome } from "../../src/core/helper/join";
import { hostEnv } from "../../src/core/hostEnv";
import { connectClient } from "../helpers/connectionClient";
import { scratchDir } from "../helpers/scratchDirs";
import { startSshServer } from "../helpers/sshServer";
import { cardBody } from "./frames";
import { FIRST_CONTACT_TIMEOUT_MS } from "./helperContact";
import { startHelper } from "./helperRun";
import { launchApp } from "./launch";
import { readInMain } from "./mainProcess";
import { joinByLink } from "./replacedPage";
import { showCard, shownCard, shownEntry } from "./stack";
import { openStep, seed, showStep, stepCard, TITLE, thread } from "./terminalStepCard";
import { pressKey, untilFocused } from "./windowKeys";

/**
 * A step only the captain can do that runs in their own terminal (the #399
 * plan; docs/required-actions.md, "A step that runs in your terminal"). The
 * card shows the command whole with Copy, Run in Terminal opens it through
 * the system's opener - here a stand-in that plays the person's terminal,
 * running the shipped wrapper under /bin/sh and pressing Return - and how it
 * ended comes back to the step's thread. Exit 0 completes the step; exit 3
 * offers it again, and its card says how that run went. A step that goes on
 * after its command asks for the rest once it exited 0. A window in front of none of its computers gets no button,
 * and the card names where to press it. Every window offers I ran it myself,
 * which finishes the step on the captain's word (INF-14990).
 */

function standInOpener(root: string): string {
  const program = join(root, "open-terminal");
  const typed = join(root, "typed");
  writeFileSync(typed, "\n");
  writeFileSync(
    program,
    `#!/bin/sh\n( SHELL=/bin/sh /bin/sh "$1" < '${typed}' > /dev/null 2>&1 & )\n`,
    { mode: 0o700 },
  );
  return program;
}

async function open(
  command: string,
  on: string[],
  { byHand, opener }: { byHand?: string; opener?: string } = {},
) {
  const userDataDir = scratchDir("infinitary-terminal-step-");
  const row = seed(userDataDir, command, on, undefined, byHand);
  const env = {
    INFINITARY_TERMINAL_OPENER: opener ?? standInOpener(scratchDir("infinitary-terminal-opener-")),
  };
  const launched = await launchApp({ userDataDir, env });
  const again = () => launchApp({ userDataDir, env });
  return { ...(await showStep(launched, row)), again };
}

/** Removes the private folder a run that was given up leaves for a late window, by the script's recorded path. */
function removeFolder(given: string): void {
  if (existsSync(given)) rmSync(dirname(readFileSync(given, "utf8")), { recursive: true });
}

/** The step's own words for finishing it by hand. */
const BY_HAND = "I turned it on";
/** What the card says up to the computer's name. */
const upToName = (words: (named: { computer: string; when: string }) => string) =>
  words({ computer: "\n", when: "" }).split("\n")[0] ?? "";
const ranInTerminal = upToName(m.cardRequiredActionLastTerminal);
const noneOpened = upToName(m.cardRequiredActionTerminalNoTerminal);

/** The step's open card as this window reads it: each button, and the one that leads. */
const buttons = (page: Page, taskId: string) =>
  page.evaluate(async (id) => {
    const actions = (await window.infinitary.cards.list()).find((card) => card.id === id)?.actions;
    return {
      labels: actions?.map((action) => action.label),
      lead: actions?.find((action) => action.default)?.label,
    };
  }, stepCard(taskId));

test("Run in Terminal runs the step's command after Return and completes it on exit 0", async () => {
  const { launched, page, card, row } = await open("printf 'switched\\n'", ["this-mac"]);
  try {
    const body = cardBody(page, TITLE);
    await expect(body.locator("pre")).toHaveText("printf 'switched\\n'");
    await expect(body.getByRole("button", { name: "Copy" })).toBeVisible();
    // Native Copy is exercised only on the disposable Linux CI desktop, never this computer's clipboard.
    if (process.platform === "linux" && process.env.CI === "true") {
      const clipboard = () =>
        readInMain(() => launched.app.evaluate(({ clipboard }) => clipboard.readText()));
      await readInMain(() =>
        launched.app.evaluate(({ clipboard }) => clipboard.writeText("before Copy")),
      );
      // e2e-frame-actions: native -- Copy copies only on a person's trusted press, which an in-frame event is not.
      await body.getByRole("button", { name: "Copy" }).click();
      await expect.poll(clipboard).toBe("printf 'switched\\n'");
    }
    await card.getByRole("button", { name: /^Run in Terminal/ }).click();
    await expect
      .poll(() => thread(page, row.id))
      .toEqual(
        expect.arrayContaining([
          expect.stringMatching(
            /^Opened in your terminal on .+\. Nothing runs until you press Return there\.$/,
          ),
          expect.stringMatching(
            /^It ran in your terminal on .+ and exited with status 0\.\n\nswitched$/,
          ),
        ]),
      );
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.infinitary.tasks.board())).tasks.find(
            (task) => task.key === row.key,
          )?.status,
      )
      .toBe("done");
  } finally {
    await launched.close();
  }
});

test("a step whose command exits 3 comes back with its output, still on its card after a restart", async () => {
  test.setTimeout(120_000);
  const opened = await open(
    `i=0; while [ $i -lt 30 ]; do i=$((i+1)); echo "line $i"; done; echo 'error: no flake'; exit 3`,
    ["this-mac"],
  );
  const { page, card, row } = opened;
  let { launched } = opened;
  try {
    expect((await buttons(page, row.id)).lead).toBe("Run here");
    await card.getByRole("button", { name: /^Run in Terminal/ }).click();
    await expect
      .poll(() => thread(page, row.id))
      .toEqual(
        expect.arrayContaining([
          expect.stringMatching(/exited with status 3\.\n\n(line \d+\n){30}error: no flake$/),
        ]),
      );
    // Offered again: the step's open card carries Run in Terminal once more.
    await expect
      .poll(async () =>
        (await page.evaluate(() => window.infinitary.cards.list()))
          .find((open) => open.id === stepCard(row.id))
          ?.actions.map((action) => action.id),
      )
      .toContain("run-in-terminal");
    const board = await page.evaluate(() => window.infinitary.tasks.board());
    expect(board.tasks.find((task) => task.key === row.key)?.status).toBe("open");
    const said = async (at: Page) => {
      const last = cardBody(at, TITLE).locator("[data-inf-last-run]");
      await expect(last).toContainText(m.cardRequiredActionLastExit({ exit: "3" }));
      await expect(last).toContainText(ranInTerminal);
      const lines = Array.from({ length: 19 }, (_, index) => `line ${index + 12}`);
      await expect(last.locator("pre")).toHaveText([...lines, "error: no flake"].join("\n"));
      await expect(last.getByRole("button", { name: "Copy" })).toBeVisible();
    };
    await said(page);
    await launched.close();
    launched = await opened.again();
    await showCard(launched.page, TITLE);
    await said(launched.page);
  } finally {
    await launched.close();
  }
});

// docs/required-actions.md, "The last run": the run comes first, then the step's own words.
test("a step that goes on after its command asks for the rest once it exited 0", async () => {
  const done = join(scratchDir("infinitary-terminal-step-"), "once");
  const { launched, page, card, row } = await open(
    `[ -f '${done}' ] && echo switched && exit 0; : > '${done}'; exit 3`,
    ["this-mac"],
    { byHand: BY_HAND },
  );
  // Another card may have taken its place while it was away for the run.
  const press = async (name: string) => {
    await showCard(page, TITLE);
    await shownEntry(page)
      .getByRole("button", { name: new RegExp(`^${name}`) })
      .click();
  };
  try {
    const first = await buttons(page, row.id);
    expect(first.lead).toBe("Run here");
    expect(first.labels).toContain("I ran it myself");
    await card.getByRole("button", { name: /^Run in Terminal/ }).click();
    const last = cardBody(page, TITLE).locator("[data-inf-last-run]");
    await expect(last).toContainText(m.cardRequiredActionLastExit({ exit: "3" }));
    expect(await buttons(page, row.id)).toEqual(first);
    await press("Run in Terminal");
    await expect(last).toContainText(m.cardRequiredActionLastExit({ exit: "0" }));
    await expect(last).toContainText(BY_HAND);
    expect((await buttons(page, row.id)).lead).toBe(BY_HAND);
    // The card overlay needs the other one, which this window leaves out.
    await showCard(page, TITLE);
    await expect(shownEntry(page).getByRole("button", { name: /^Run again/ })).toHaveCount(1);
    await expect(shownEntry(page).getByRole("button", { name: /^(Run|I ran)/ })).toHaveCount(1);
    const status = async () =>
      (await page.evaluate(() => window.infinitary.tasks.board())).tasks.find(
        (task) => task.key === row.key,
      )?.status;
    expect(await status()).toBe("open");
    await press(BY_HAND);
    await expect.poll(status).toBe("done");
  } finally {
    await launched.close();
  }
});

// docs/terminals.md: the card overlay draws no terminal, so Run in Terminal leads there. Its page is
// the window's own, marked by its preload (docs/card-overlay.md), as this reload marks it.
test("the card overlay leads with Run in Terminal, and its Run again opens it once more", async () => {
  const { launched, page, row } = await open("echo switched", ["this-mac"], { byHand: BY_HAND });
  try {
    await page.addInitScript((mark) => {
      const put = () => document.documentElement?.setAttribute(mark, "");
      put();
      new MutationObserver(put).observe(document, { childList: true });
    }, CARD_OVERLAY_ATTRIBUTE);
    await page.reload();
    const named = (name: RegExp) => shownEntry(page).getByRole("button", { name });
    const runs = async () =>
      (await thread(page, row.id)).filter((line) => line.includes("exited with status 0")).length;
    await showCard(page, TITLE);
    await expect(named(/^Run in Terminal/)).toHaveAttribute("data-card-action-default", "");
    await expect(named(/^Run here/)).toHaveCount(0);
    await named(/^Run in Terminal/).click();
    await expect.poll(runs).toBe(1);
    await showCard(page, TITLE);
    await expect(named(/^Run again/)).toHaveCount(1);
    await named(/^Run again/).click();
    await expect.poll(runs).toBe(2);
  } finally {
    await launched.close();
  }
});

// docs/required-actions.md, "Opening it": an opener's success is not an open terminal.
test("a terminal that never opens says so within 30 seconds, and a late window runs nothing", async () => {
  test.setTimeout(120_000);
  const root = scratchDir("infinitary-terminal-opener-");
  const [opener, given, ran] = [join(root, "open"), join(root, "given"), join(root, "ran")];
  writeFileSync(opener, `#!/bin/sh\nprintf '%s' "$1" > '${given}'\n`, { mode: 0o700 });
  const { launched, page, card, row } = await open(`: > '${ran}'`, ["this-mac"], { opener });
  try {
    const pressed = Date.now();
    await card.getByRole("button", { name: /^Run in Terminal/ }).click();
    const last = cardBody(page, TITLE).locator("[data-inf-last-run]");
    await expect(last).toContainText(noneOpened, { timeout: 40_000 });
    // The 30 seconds are the host's; the rest is this window drawing the card again.
    expect(Date.now() - pressed).toBeLessThan(35_000);
    expect(await thread(page, row.id)).toEqual([
      expect.stringMatching(
        /^No terminal opened on .+\. Copy the command and run it there yourself\.$/,
      ),
    ]);
    const lateWindow = spawnSync("/bin/sh", [readFileSync(given, "utf8")], {
      input: "\n\n",
      env: hostEnv({ SHELL: "/bin/sh" }),
      encoding: "utf8",
    });
    expect(lateWindow.stdout.trim()).toBe(m.terminalStepLate());
    expect(existsSync(ran)).toBe(false);
  } finally {
    await launched.close();
    removeFolder(given);
  }
});

// The press comes from the window of the computer the step names, over the real link to a real service there.
test("another computer's terminal is said to have opened only once the step's script started there", async () => {
  test.setTimeout(180_000);
  const userDataDir = scratchDir("infinitary-terminal-step-");
  const dataDir = realpathSync(scratchDir("infinitary-terminal-computer-"));
  const root = scratchDir("infinitary-terminal-opener-");
  const [opener, opens, started] = [join(root, "open"), join(root, "opens"), join(root, "started")];
  const given = join(root, "given");
  // It fails until `opens` is there; then its window takes two seconds to start the script.
  writeFileSync(
    opener,
    `#!/bin/sh\n[ -f '${opens}' ] || { printf '%s' "$1" > '${given}'; exit 1; }\n` +
      `( sleep 2; : > '${started}'; printf '\\n' | SHELL=/bin/sh /bin/sh "$1" > /dev/null 2>&1 ) &\n`,
    { mode: 0o700 },
  );
  const env = { INFINITARY_JOINS_FROM_ANOTHER_MAC: "1" };
  let home = await launchApp({ userDataDir, env });
  let stop = async () => {};
  const was = process.env.INFINITARY_TERMINAL_OPENER;
  try {
    const invite = await home.page.evaluate(() =>
      window.infinitary.devices.invite({ kind: "mac" }),
    );
    const joined = await joinHome({
      text: invite.link,
      dataDir,
      io: { say: () => {}, ask: async () => "yes" },
      // Another account of this computer, as a second computer would be.
      device: {
        name: "Build box",
        user: { name: "builder", uid: (process.getuid?.() ?? userInfo().uid) + 1000 },
      },
      timeoutMs: 5_000,
    });
    if (!joined.ok) throw new Error(joined.reason);
    await home.close();
    const row = seed(userDataDir, "echo switched", [joined.grant.deviceId]);
    home = await launchApp({ userDataDir, env });
    process.env.INFINITARY_TERMINAL_OPENER = opener;
    const service = startHelper({ dataDir, say: () => {}, retryMs: [50], log: () => {} });
    if (!service.ok) throw new Error(service.reason);
    stop = () => service.run.stop();
    await expect
      .poll(() => service.run.state().contact, { timeout: FIRST_CONTACT_TIMEOUT_MS })
      .toBe("in-reach");
    const { page } = await showStep(home, row);
    const there = await connectClient(joined.grant, {
      as: "view",
      changes: CONTRACT_CHANGES.names,
    });
    const press = () =>
      there.invoke("inf:cards:act", [stepCard(row.id), "run-in-terminal", "chrome"]);
    const name = await page.evaluate(
      async (id) => (await window.infinitary.devices.list()).find((one) => one.id === id)?.name,
      joined.grant.deviceId,
    );
    await press();
    await expect
      .poll(() => thread(page, row.id))
      .toEqual([m.cardRequiredActionTerminalNoTerminal({ computer: name ?? "" })]);
    await openStep(page, row);
    writeFileSync(opens, "");
    await press();
    const opened = m.cardRequiredActionTerminalOpened({ computer: name ?? "" });
    let early = false;
    await expect
      .poll(async () => {
        const said = (await thread(page, row.id)).includes(opened);
        if (said && !existsSync(started)) early = true;
        return said;
      })
      .toBe(true);
    expect(early).toBe(false);
    await expect
      .poll(async () => (await thread(page, row.id)).slice(1))
      .toEqual([
        opened,
        `${m.cardRequiredActionTerminalRan({ computer: name ?? "", exit: "0" })}\n\nswitched`,
      ]);
    await there.close();
  } finally {
    if (was === undefined) delete process.env.INFINITARY_TERMINAL_OPENER;
    else process.env.INFINITARY_TERMINAL_OPENER = was;
    await stop();
    await home.close();
    removeFolder(given);
  }
});

test("a window in front of none of the step's computers names where to press Run in Terminal", async () => {
  const { launched, page, card, row } = await open("printf 'switched\\n'", ["build-box"]);
  try {
    await expect(card.getByRole("button", { name: /^Run in Terminal/ })).toHaveCount(0);
    const body = cardBody(page, TITLE);
    await expect(body.locator("pre")).toHaveText("printf 'switched\\n'");
    await expect(
      body.getByText(
        "Press Run here in Infinitary on a computer to run it in this card, or Run in Terminal on build-box. Either shows this command again and runs it only when you press Return.",
      ),
    ).toBeVisible();
    // A press this window cannot see is refused before the card closes, naming where to press.
    const refused = await page.evaluate(async (id) => {
      try {
        await window.infinitary.cards.act(id, "run-in-terminal", "chrome");
        return "";
      } catch (error) {
        return (error as Error).message;
      }
    }, stepCard(row.id));
    expect(refused).toContain("or Run in Terminal on build-box.");
    await expect(shownCard(page, TITLE)).toBeVisible();
  } finally {
    await launched.close();
  }
});

test("I ran it myself finishes the step from a window in front of none of its computers", async () => {
  const { launched, page, card, row } = await open("printf 'switched\\n'", ["build-box"]);
  try {
    await expect(card.getByRole("button", { name: /^Run in Terminal/ })).toHaveCount(0);
    await card.getByRole("button", { name: /^I ran it myself/ }).click();
    // Finished on the captain's word, which the step's record says, not on a run.
    await expect
      .poll(async () => {
        const task = (await page.evaluate(() => window.infinitary.tasks.board())).tasks.find(
          (entry) => entry.key === row.key,
        );
        return [task?.status, task?.requiredAction?.result];
      })
      .toEqual(["done", "Confirmed by you"]);
    await expect
      .poll(async () =>
        (await page.evaluate(() => window.infinitary.cards.list())).some(
          (open) => open.id === stepCard(row.id),
        ),
      )
      .toBe(false);
  } finally {
    await launched.close();
  }
});

// docs/keyboard.md and docs/required-actions.md: a paired window can finish
// the step by keys, without opening a terminal on either computer.
test("Run over SSH reviews the exact command by keyboard and records the remote exit", async () => {
  const userDataDir = scratchDir("infinitary-step-home-");
  const remote = scratchDir("infinitary-step-ssh-");
  const receipt = join(remote, "receipt");
  const command = `printf '%s' ready > ${shellWord(receipt)}`;
  const row = seed(userDataDir, command, ["this-mac"]);
  const server = await startSshServer();
  const apps: Awaited<ReturnType<typeof launchApp>>[] = [];
  try {
    const home = await launchApp({
      userDataDir,
      env: {
        INFINITARY_DEVICE_NAME: "Studio",
        INFINITARY_JOINS_FROM_ANOTHER_MAC: "1",
        INFINITARY_STAND_IN_OWN_SSH_PORT: String(server.port),
      },
    });
    apps.push(home);
    const invite = await home.page.evaluate(() =>
      window.infinitary.devices.invite({ kind: "mac" }),
    );
    const view = await launchApp({
      env: {
        INFINITARY_DEVICE_NAME: "Laptop",
        INFINITARY_SSH: server.ssh({ remote: { HOME: remote } }).program,
      },
    });
    apps.push(view);
    await joinByLink(view.page, invite.link);
    await expect(view.page.locator("[data-remote-control]")).toHaveAttribute(
      "data-remote-control",
      "in-reach",
    );
    const { card, page } = await showStep(view, row);
    const review = card.getByRole("button", { name: "Run over SSH" });
    await expect(review).toBeVisible();
    await pressKey(card.getByRole("button", { name: /^Not now/ }), "Shift+Tab");
    await untilFocused(review);
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Run on Studio" });
    await expect(dialog.locator("[data-admin-command]")).toHaveText(command);
    await untilFocused(dialog.getByLabel("Administrator password"));
    await page.keyboard.press("Shift+Tab");
    await untilFocused(dialog.getByRole("button", { name: "Run command" }));
    await page.keyboard.press("Enter");
    await expect
      .poll(async () => {
        const step = (await home.page.evaluate(() => window.infinitary.tasks.board())).tasks.find(
          (t) => t.key === row.key,
        );
        return [step?.status, step?.requiredAction?.result];
      })
      .toEqual(["done", "Ran over SSH"]);
    expect(readFileSync(receipt, "utf8")).toBe("ready");
  } finally {
    try {
      for (const app of apps.reverse()) await app.close();
    } finally {
      await server.stop();
    }
  }
});

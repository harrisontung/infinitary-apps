import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import type { ScriptedCall } from "../helpers/scriptedCalls";
import { browser } from "./browserScript";
import { launchApp } from "./launch";
import { type Scenario, SPAWN_PROMPT_MARKER } from "./mockProvider";
import { DRAWN, PERSONS_CHROME, personsOwnChrome } from "./ownChromePerson";
import { promptInput } from "./prompt";
import { providerMessages } from "./providerRequest";
import { settingsSection } from "./settings";
import { showCard } from "./stack";
import { pressKey, pressWindowKey } from "./windowKeys";

/**
 * The app, its extension and a real Chrome together (docs/task-browser.md,
 * "The person's own Chrome"): what the person presses in Settings, on a card
 * and in Chrome itself, and where each task's pages then open. Only the model
 * is scripted. It runs where `INFINITARY_TEST_OWN_CHROME` names Chrome for
 * Testing (docs/testing/own-chrome.md) and holds no test elsewhere, as no
 * ordinary journey run has that program; what each end does by itself is
 * src/main/host/ownChrome/ownChrome.integration.test.ts's.
 */
const it = PERSONS_CHROME ? test : () => undefined;

/** Each crewmate runs what the journey gives it, one call a turn, and looks again meanwhile. */
function crew() {
  const given = new Map<string, (ScriptedCall | "end")[]>();
  const heard = new Map<string, string[]>();
  let turn = 0;
  const scenario: Scenario =
    () =>
    ({ body, isFirstmate, wantsStream }) => {
      if (isFirstmate || !wantsStream) return undefined;
      const name = [...given.keys()].find((each) => body.includes(`browse for ${each}`));
      if (!name) return undefined;
      const answers = providerMessages(body).filter(({ role }) => role === "tool");
      heard.set(
        name,
        answers.map(({ text }) => text),
      );
      const next = given.get(name)?.shift();
      if (next === "end") return { text: "done" };
      turn += 1;
      const wait = { command: `sleep 0.3 # ${turn}`, description: "Wait" };
      return { calls: [next ?? { name: "bash", args: wait }] };
    };
  const until = async (name: string, mark: RegExp): Promise<string> => {
    const answer = () => heard.get(name)?.findLast((text) => mark.test(text));
    await expect.poll(answer, { timeout: 60_000 }).toBeDefined();
    return answer() ?? "";
  };
  return {
    scenario,
    start: async (page: Page, name: string) => {
      given.set(name, []);
      await promptInput(page).fill(`${SPAWN_PROMPT_MARKER} browse for ${name}`);
      await promptInput(page).press("Enter");
      await expect.poll(() => heard.has(name), { timeout: 60_000 }).toBe(true);
    },
    open: async (name: string, url: string): Promise<string> => {
      const call = browser("open", url);
      turn += 1;
      const mark = `ran-${turn}`;
      const { command } = call.args as { command: string };
      given
        .get(name)
        ?.push({ ...call, args: { ...call.args, command: `${command}; echo ${mark}` } } as never);
      const said = await until(name, new RegExp(mark));
      expect(said).not.toContain("REFUSED");
      return said;
    },
    /** Ask for the person on a card, as a sign-in or for another reason. */
    ask: async (name: string, site: string, signIn: boolean) => {
      const title = `${signIn ? "Sign in to" : "Look at"} ${site} for ${name}`;
      given.get(name)?.push(
        {
          name: "emit_card",
          args: {
            id: signIn ? "sign-in" : "look",
            title,
            body: "<p>The site needs you.</p>",
            browser_handoff: { site, reason: "The site needs you", after: "read the page" },
            ...(signIn ? { browser_sign_in: true } : {}),
            actions: [
              { id: "leave", label: "Leave waiting" },
              {
                id: "open",
                label: "Open the browser",
                default: true,
                effect: { kind: "open", target: "browser" },
              },
            ],
          },
        },
        "end",
      );
      return title;
    },
  };
}

it("tasks use the Chrome a person added the extension to, until the person stops them", async () => {
  test.setTimeout(300_000);
  const person = await personsOwnChrome();
  const tasks = crew();
  const policyDir = scratchDir("infinitary-policy-");
  const launched = await launchApp({
    withMockProvider: true,
    scenarios: [tasks.scenario],
    env: { ...person.env, INFINITARY_MANAGED_POLICY_DIR: policyDir },
  });
  const { page } = launched;
  const view = () =>
    page.evaluate(async () => (await window.infinitary.browser.ownChrome()).computers[0]?.view);
  const task = async (name: string) => {
    const found = await page.evaluate(async (wanted) => {
      const { tasks: all } = await window.infinitary.tasks.board();
      const row = all.find(({ title }) => title.includes(wanted));
      return (
        row && { id: row.id, browser: (await window.infinitary.tasks.detail(row.id))?.browser }
      );
    }, `browse for ${name}`);
    if (!found) throw new Error(`no task browses for ${name}`);
    return found;
  };
  /** A computer runs only so many task browsers at once. */
  const close = async (...names: string[]) => {
    for (const name of names)
      await page.evaluate((id) => window.infinitary.browser.stop(id), (await task(name)).id);
  };
  const control = async (name: string, way: "take" | "return") => {
    const { id, browser: fact } = await task(name);
    const { session, generation } = fact as { session: string; generation: number };
    return page.evaluate(([at, press, handle]) => window.infinitary.browser[press](at, handle), [
      id,
      way,
      { session, generation },
    ] as const);
  };
  const chromeState = async (name: string) => {
    const { browser: fact } = await task(name);
    return fact?.state === "open" ? fact.chrome?.state : undefined;
  };
  /** The buttons of the card on the stage, with the one that leads. */
  const offers = async (title: string) => {
    await showCard(page, title);
    return page.evaluate(
      async (wanted) =>
        (await window.infinitary.cards.list())
          .find((card) => card.title === wanted)
          ?.actions.map(({ label, default: leads }) => (leads ? `${label} (leads)` : label)),
      title,
    );
  };
  const box = settingsSection(page, "integrations").locator("[data-own-chrome]");
  const settings = async () => {
    await pressWindowKey(launched.app, ",", ["meta"]);
    await pressKey(page.getByRole("tab", { name: "Integrations", exact: true }), "Enter");
  };
  try {
    await person.open();

    await test.step("Add to Chrome joins the extension in the Chrome that is open", async () => {
      await settings();
      await pressKey(
        box.getByRole("switch", { name: m.settingsOwnChromeUse(), exact: true }),
        "Space",
      );
      await pressKey(
        page.getByRole("dialog").getByRole("button", { name: m.settingsOwnChromeAdd() }),
        "Enter",
      );
      await expect.poll(async () => (await view())?.link, { timeout: 60_000 }).toBe("connected");
      await page.keyboard.press("Escape");
    });

    const ONE = "https://news.example/one";
    const TWO = "https://news.example/two";
    await test.step("a task's page opens there, and the extension's button takes control on it", async () => {
      await tasks.start(page, "headlines");
      await tasks.open("headlines", ONE);
      expect(person.reached("news.example/one")).toBe(true);
      await expect.poll(() => person.button(ONE)).toBe(m.cardBrowserTakeControl());
    });

    await test.step("control taken leaves the tab to the person, and returned goes on where they left it", async () => {
      expect(await control("headlines", "take")).toEqual({ ok: true });
      await person.browse(ONE, TWO);
      await expect.poll(() => person.button(TWO)).toBe(m.cardBrowserReturnControl());
      expect(await control("headlines", "return")).toEqual({ ok: true });
      await expect.poll(() => person.button(TWO)).toBe(m.cardBrowserTakeControl());
    });

    await test.step("closing the task's whole tab group ends its use of Chrome", async () => {
      expect(await person.closeGroup(TWO)).toBe(1);
      await tasks.open("headlines", "https://news.example/after-the-group");
      expect(await chromeState("headlines")).toBe("stopped");
      expect(person.reached("news.example/after-the-group")).toBe(false);
    });

    await test.step("a site that asks first waits for the button the app adds, which leads only on a sign-in", async () => {
      await page.evaluate(() =>
        window.infinitary.browser.changeOwnChrome({
          kind: "ask-first",
          site: "bank.example",
          ask: true,
        }),
      );
      const use = m.cardBrowserChromeUse({ site: "bank.example" });
      for (const [name, signIn] of [
        ["payments", false],
        ["balances", true],
      ] as const) {
        await tasks.start(page, name);
        await tasks.open(name, `https://bank.example/${name}`);
        const title = await tasks.ask(name, "bank.example", signIn);
        const shown = await offers(title);
        expect(shown).toContain(signIn ? `${use} (leads)` : use);
        if (!signIn) expect(shown).toContain("Open the browser (leads)");
      }
      expect(person.reached("bank.example/balances")).toBe(false);
      await page.getByRole("button", { name: use, exact: true }).click();
      await expect
        .poll(() => person.reached("bank.example/balances"), { timeout: 30_000 })
        .toBe(true);
      expect(person.reached("bank.example/payments")).toBe(false);
      const later = page.locator('[data-browser-chrome-rule="bank.example"]');
      await expect(later.getByRole("radio", { name: m.cardBrowserRuleAsk() })).toBeChecked();
      await pressKey(later.getByRole("radio", { name: m.cardBrowserRuleAutomatic() }), "Space");
      await expect.poll(async () => (await view())?.asksFirst).toEqual([]);
      await close("headlines", "payments", "balances");
    });

    await test.step("with Chrome closed only a sign-in offers to open it, and only that press does", async () => {
      await person.quit();
      const before = person.starts();
      for (const [name, signIn] of [
        ["weather", false],
        ["letters", true],
      ] as const) {
        await tasks.start(page, name);
        await tasks.open(name, `https://news.example/${name}`);
        const shown = await offers(await tasks.ask(name, "news.example", signIn));
        expect(shown?.some((label) => label.startsWith(m.cardBrowserChromeOpen()))).toBe(signIn);
      }
      expect(person.starts()).toBe(before);
      // The app's own start opens nothing in this journey on Windows (`ownChromePerson.ts`).
      if (process.platform === "win32") {
        await close("weather", "letters");
        return person.open();
      }
      await page.getByRole("button", { name: m.cardBrowserChromeOpen(), exact: true }).click();
      await expect
        .poll(() => person.reached("news.example/letters"), { timeout: 60_000 })
        .toBe(true);
      expect(person.starts()).toBe(before + 1);
      await close("weather", "letters");
    });

    if (DRAWN)
      await test.step("a second profile waits for its switch, which stops the tasks in the first", async () => {
        await expect.poll(async () => (await view())?.link, { timeout: 60_000 }).toBe("connected");
        await tasks.start(page, "first");
        await tasks.open("first", "https://news.example/first");
        await settings();
        await pressKey(box.locator("[data-own-chrome-add-profile]"), "Enter");
        await person.open("Profile 1");
        const second = box.getByRole("switch", {
          name: m.settingsOwnChromeProfileUse({
            profile: m.settingsOwnChromeProfileNumber({ number: "2" }),
          }),
        });
        await expect(second).not.toBeChecked({ timeout: 60_000 });
        await pressKey(second, "Space");
        await expect(second).toBeChecked();
        await expect.poll(async () => (await view())?.profiles?.[1]?.on).toBe(true);
        await page.keyboard.press("Escape");
        await tasks.open("first", "https://news.example/after-the-switch");
        expect(await chromeState("first")).toBe("stopped");
        expect(person.reached("news.example/after-the-switch")).toBe(false);
        await tasks.start(page, "second");
        await tasks.open("second", "https://news.example/second");
        const at = await person.profileOf("https://news.example/second");
        expect(at).toBeDefined();
        expect(at).not.toBe(await person.profileOf("https://news.example/first"));
        await close("first", "second");
      });

    await test.step("the organization's no keeps every task out of it", async () => {
      // e2e-fixture: input -- the organization's own policy file
      writeFileSync(
        join(policyDir, "managed-policy.json"),
        JSON.stringify({ disableOwnChrome: true }),
      );
      await expect.poll(async () => (await view())?.organization).toBe(true);
      await tasks.start(page, "held-off");
      await tasks.open("held-off", "https://news.example/held-off");
      expect(person.reached("news.example/held-off")).toBe(false);
    });
  } finally {
    await person.quit().catch(() => undefined);
    await launched.close();
    person.close();
  }
});

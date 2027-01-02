import { HERE } from "@shared/deviceNames";
import * as m from "@shared/i18n/messages.generated";
import { chromeWords } from "@shared/taskBrowser";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  type FakePage,
  flush,
  harness,
  openPopup,
} from "../../../tests/helpers/taskBrowserStandIn";
import { type HostOwnChrome, type HostOwnChromeGap, HostOwnChromeRefused } from "../host";
import { TASK_BROWSER_COMMAND_MS } from "./browserRecord";
import type { OwnChromeChoice } from "./ownChrome";
import { WebSignIns } from "./webSignIns";

/**
 * Which pages a task opens in the person's own Chrome, when they leave it and
 * what its crewmate hears (docs/task-browser.md, "The person's own Chrome"),
 * against the stand-in host. That no listed site is ever reached is
 * `ownChrome.bounded.test.ts`.
 */

const NEWS = "https://news.example/today";
const MAIL = "https://mail.bank.example/inbox";

function person(
  chose: Partial<OwnChromeChoice> & { gap?: () => HostOwnChromeGap | undefined } = {},
) {
  const sites = ["bank.example"];
  const yes = new Set<string>();
  return {
    sites,
    yes,
    ownChrome: {
      uses: () => true,
      asksFirst: () => sites,
      allowed: (taskId: string, site: string) => yes.has(`${taskId} ${site}`),
      title: (taskId: string) => `${taskId} Read the news`,
      ...chose,
    },
  };
}

const places = (pages: readonly FakePage[]) =>
  pages.map(
    (page) =>
      `${page.inOwnChrome ? "own" : "fresh"}${page.passed ? ` ${page.passed}` : page.closed ? " closed" : ""}`,
  );
const settle = async () => {
  for (let turn = 0; turn < 5; turn += 1) await flush();
};

describe("a task's page, where the person lets tasks use their own Chrome", () => {
  it("opens there, in the task's own titled group, and its crewmate hears where it is once", async () => {
    const { ownChrome } = person();
    const { browsers, pages } = harness({ ownChrome });
    const first = await browsers.forTask("t1").navigate({ url: NEWS });
    expect(places(pages)).toEqual(["own"]);
    expect(pages[0]?.inOwnChrome).toMatchObject({
      group: { task: "t1", title: "t1 Read the news" },
      keepsFrom: ["bank.example"],
    });
    expect(JSON.stringify(first)).toContain("in the captain's own Chrome");
    const second = await browsers.forTask("t1").navigate({ url: "https://other.example/" });
    expect(places(pages)).toEqual(["own"]);
    expect(JSON.stringify(second)).not.toContain("in the captain's own Chrome");
  });

  it.each([
    ["a page of this computer", "http://localhost:5173/"],
    ["a name with no dot", "https://intranet/"],
    ["a name of the home network", "https://printer.local/"],
  ])("opens %s in Infinitary's own browser", async (_what, url) => {
    const { browsers, pages } = harness({ ownChrome: person().ownChrome });
    await browsers.forTask("t1").navigate({ url });
    expect(places(pages)).toEqual(["fresh"]);
  });

  it("opens a site listed to ask first in Infinitary's own browser, and in Chrome for the task with a yes alone", async () => {
    const { ownChrome, yes } = person();
    yes.add("t2 bank.example");
    const { browsers, pages } = harness({ ownChrome });
    const asked = await browsers.forTask("t1").navigate({ url: MAIL });
    await browsers.forTask("t2").navigate({ url: MAIL });
    expect(places(pages)).toEqual(["fresh", "own"]);
    expect(JSON.stringify(asked)).toContain("wants to be asked before a task uses");
  });

  it.each([
    ["closed", "is not open"],
    ["no-extension", "extension is not answering"],
    ["other-version", "another version than this app"],
    ["not-trusted", "not one the captain joined"],
    ["no-window", "has no window"],
    ["no-tab", "opened no tab that answered"],
  ] as const)(
    "falls back to Infinitary's own browser when Chrome is %s, and says why",
    async (gap, words) => {
      const { ownChrome } = person({ gap: () => gap });
      const { browsers, pages } = harness({ ownChrome });
      const answer = await browsers.forTask("t1").navigate({ url: NEWS });
      expect(places(pages)).toEqual(["fresh"]);
      expect(JSON.stringify(answer)).toContain(words);
    },
  );

  it("waits once on a Chrome that opens no tab, and tries it again at the next open", async () => {
    const { ownChrome } = person();
    let tries = 0;
    const { browsers, pages } = harness({
      ownChrome: {
        ...ownChrome,
        host: {
          ready: () => true,
          gap: async () => undefined,
          open: async () => {
            tries += 1;
            throw new HostOwnChromeRefused("no-tab");
          },
        },
      },
    });
    const answer = await browsers.forTask("t1").navigate({ url: NEWS });
    expect(places(pages)).toEqual(["fresh"]);
    expect(answer.text).toContain("opened no tab that answered");
    expect(tries).toBe(1);
    await browsers.forTask("t1").navigate({ url: NEWS });
    expect(tries).toBe(2);
  });

  it("tries Chrome afresh at the crewmate's open after the captain's Open again found no window", async () => {
    const gaps: (HostOwnChromeGap | undefined)[] = [];
    // A Stop browser would end the task's use of Chrome, so its stops here count for nothing.
    const { browsers, pages } = harness({
      ownChrome: person({ gap: () => gaps.shift(), stopped: () => false }).ownChrome,
    });
    await browsers.forTask("t1").navigate({ url: NEWS });
    browsers.stopByCaptain("t1");
    gaps.push(undefined, "no-window");
    expect(await browsers.reopen("t1")).toEqual({ ok: true });
    expect(gaps).toEqual([]);
    const { text } = await browsers.forTask("t1").navigate({ url: NEWS });
    expect(places(pages)).toEqual(["own left", "fresh closed", "own"]);
    expect(text).not.toContain("has no window");
    // So does one that starts the browser itself, once Chrome is there.
    browsers.stopByCaptain("t1");
    gaps.push(undefined, "no-window");
    await browsers.reopen("t1");
    browsers.stopByCaptain("t1");
    gaps.push("closed");
    await browsers.forTask("t1").navigate({ url: NEWS });
    expect(places(pages).at(-1)).toBe("own");
  });

  it.each([
    ["the site is listed to ask first", MAIL, undefined, "wants to be asked before"],
    ["Chrome is closed", NEWS, "closed", "is not open"],
  ] as const)(
    "names no missing sign-in where the kept profile opens the page signed in, when %s",
    async (_why, url, gap, words) => {
      const signIns = new WebSignIns(scratchDir("infinitary-web-sign-ins-"), () => 1_000);
      signIns.record(new URL(url).hostname, { automatic: true });
      const { browsers, pages } = harness({
        ownChrome: person({ gap: () => gap }).ownChrome,
        signIns,
      });
      const { text } = await browsers.forTask("t1").navigate({ url });
      expect(pages.at(-1)?.opened.kept).toBe(true);
      expect(text).toContain(words);
      expect(text).not.toContain("without the captain's sign-ins");
      const other = await browsers
        .forTask("t2")
        .navigate({ url: "https://mail.bank.example/other" });
      expect(other.text.includes("without the captain's sign-ins")).toBe(url !== MAIL);
    },
  );

  it("says why when Chrome goes between its check and the tab", async () => {
    let checks = 0;
    const { ownChrome } = person({ gap: () => (++checks === 1 ? undefined : "no-window") });
    const { browsers, pages } = harness({ ownChrome });
    const answer = await browsers.forTask("t1").navigate({ url: NEWS });
    expect(places(pages)).toEqual(["fresh"]);
    expect(JSON.stringify(answer)).toContain("has no window");
  });

  it.each([
    ["a listed site", MAIL],
    ["this computer", "https://127.0.0.1:8443/"],
    ["the home network", "https://printer.local/"],
  ])("moves a page that goes to %s out of Chrome, and never loads it there", async (_what, url) => {
    const { browsers, pages } = harness({ ownChrome: person().ownChrome });
    await browsers.forTask("t1").navigate({ url: NEWS });
    expect(pages[0]?.opened.allow({ url, topLevel: true })).toBe(false);
    await settle();
    expect(places(pages)).toEqual(["own closed", "fresh"]);
    expect(pages[1]?.current).toBe(url);
    expect(JSON.stringify(await browsers.forTask("t1").inspect({}))).toContain(
      "is kept out of the captain's own Chrome",
    );
  });

  it("lets go of the tab while the captain has it, takes no input for it, and drives the same tab on at the return", async () => {
    const { browsers, pages } = harness({ ownChrome: person().ownChrome });
    await browsers.forTask("t1").navigate({ url: NEWS });
    const handle = { session: browsers.session, generation: 1 };
    expect(await browsers.takeControl("t1", handle)).toEqual({ ok: true });
    expect(places(pages)).toEqual(["own held"]);
    const before = pages[0]?.effects.length;
    for (const input of [
      { kind: "open", url: MAIL },
      { kind: "http", url: "http://news.example/today" },
      { kind: "go", go: "reload" },
    ] as const)
      expect(await browsers.captainInput("t1", input)).toMatchObject({ ok: false });
    expect(pages[0]?.effects.length).toBe(before);
    const at = "https://news.example/where-the-captain-left-it";
    (pages[0] as FakePage).current = at;
    expect(await browsers.returnControl("t1", handle)).toEqual({ ok: true });
    expect(places(pages)).toEqual(["own closed", "own"]);
    expect(pages[1]?.inOwnChrome?.from).toBe(pages[0]);
    expect(pages[1]?.current).toBe(at);
  });

  it.each([
    ["a listed site", MAIL],
    ["the home network", "https://printer.local/"],
  ])(
    "leaves a tab the captain returns at %s theirs, and opens the page in its own browser",
    async (_what, at) => {
      const { browsers, pages } = harness({ ownChrome: person().ownChrome });
      await browsers.forTask("t1").navigate({ url: NEWS });
      const handle = { session: browsers.session, generation: 1 };
      await browsers.takeControl("t1", handle);
      (pages[0] as FakePage).current = at;
      expect(await browsers.returnControl("t1", handle)).toEqual({ ok: true });
      expect(places(pages)).toEqual(["own left", "fresh"]);
      expect(pages[1]?.current).toBe(at);
    },
  );

  it("reads nothing out of a listed page Chrome kept a copy of, and leaves it", async () => {
    const { ownChrome, yes } = person();
    yes.add("t1 bank.example");
    const { browsers, pages } = harness({ ownChrome });
    await browsers.forTask("t1").navigate({ url: MAIL });
    const page = pages[0] as FakePage;
    page.history = async () => {
      yes.clear();
      page.opened.onNavigated(MAIL);
      return { ok: true };
    };
    const back = await browsers.forTask("t1").navigate({ go: "back" });
    expect(back.text).toContain("opening again in Infinitary's own browser");
    expect(back.text).not.toContain("Sign up");
    await settle();
    expect(places(pages)).toEqual(["own closed", "fresh"]);
  });

  it("refuses a page's own pop-up, frame or picture of a listed site or a private address, and stays", async () => {
    const { browsers, pages } = harness({
      ownChrome: person().ownChrome,
      privateSites: () => ["wiki.corp.example"],
    });
    await browsers.forTask("t1").navigate({ url: NEWS });
    const page = pages[0] as FakePage;
    expect(page.opened.allow({ url: MAIL, topLevel: false })).toBe(false);
    expect(openPopup(page, MAIL)).toBeUndefined();
    for (const inside of [
      "https://192.168.1.4/",
      "https://127.0.0.1:8443/",
      "https://printer.local/",
      "https://intranet/",
      "https://wiki.corp.example/",
    ])
      expect(page.opened.allow({ url: inside, topLevel: false }), inside).toBe(false);
    expect(openPopup(page, "https://other.example/")).toBeDefined();
    await settle();
    expect(page.closed).toBe(false);
  });

  it("opens no more there once the person stopped the task in Chrome, until the task ends", async () => {
    const { browsers, pages } = harness({ ownChrome: person().ownChrome });
    await browsers.forTask("t1").navigate({ url: NEWS });
    pages[0]?.inOwnChrome?.onStopped();
    expect(browsers.fact("t1")).toMatchObject({ state: "stopped", stopped: "captain" });
    const next = await browsers.forTask("t1").navigate({ url: NEWS });
    await browsers.forTask("t2").navigate({ url: NEWS });
    expect(places(pages)).toEqual(["own left", "fresh", "own"]);
    expect(JSON.stringify(next)).toContain("the captain stopped this task in their own Chrome");
  });

  it("says what a command did is unknown when its tab closed under it", async () => {
    const { browsers, pages } = harness({ ownChrome: person().ownChrome });
    await browsers.forTask("t1").navigate({ url: NEWS });
    const page = pages[0] as FakePage;
    page.history = async () => {
      page.opened.onGone("lost");
      return { ok: true };
    };
    const answer = await browsers.forTask("t1").navigate({ go: "back" });
    expect(answer.refused).toBe("refused");
    expect(answer.text).toContain("what it did is unknown");
  });

  it("names a sleeping display as a reason when Chrome holds a click past its bound", async () => {
    const { browsers, pages, fire } = harness({ ownChrome: person().ownChrome });
    const crew = browsers.forTask("t1");
    await crew.navigate({ url: NEWS });
    const page = pages[0] as FakePage;
    page.click = () => new Promise(() => undefined);
    const ref = /g\d+:e\d+/.exec((await crew.inspect({ full: true })).text)?.[0];
    const held = crew.act({ action: "click", ref });
    await settle();
    fire(TASK_BROWSER_COMMAND_MS);
    const answer = await held;
    expect(answer.refused).toBe("refused");
    expect(answer.text).toContain("did not click on the page within 30 seconds");
    expect(answer.text).toContain("its display is asleep");
  });

  it("offers no sign-in there and reads no storage of it", async () => {
    const signIns = new WebSignIns(scratchDir("infinitary-web-sign-ins-"), () => 1_000);
    const { browsers, pages } = harness({ ownChrome: person().ownChrome, signIns });
    await browsers.forTask("t1").navigate({ url: NEWS });
    const { session = "", generation = 0 } = browsers.fact("t1") ?? {};
    await browsers.takeControl("t1", { session, generation });
    expect(await browsers.returnControl("t1", { session, generation })).toEqual({ ok: true });
    await settle();
    expect(browsers.fact("t1")).not.toHaveProperty("offer");
    expect(places(pages)).toEqual(["own closed", "own"]);
    expect(signIns.list()).toEqual([]);
  });

  it("opens a page's tabs again under the list as the person changes it", async () => {
    const { ownChrome, sites } = person();
    const { browsers, pages } = harness({ ownChrome });
    await browsers.forTask("t1").navigate({ url: NEWS });
    sites.push("shop.example");
    await browsers.ownChromeChanged();
    expect(places(pages)).toEqual(["own closed", "own"]);
    expect(pages[1]?.inOwnChrome?.keepsFrom).toEqual(["bank.example", "shop.example"]);
    sites.push("news.example");
    await browsers.ownChromeChanged();
    expect(places(pages)).toEqual(["own closed", "own closed", "fresh"]);
  });

  /** A task's request at a page whose Chrome was closed as it opened, and the press of its Open Chrome. */
  async function asked(starts: () => HostOwnChromeGap | undefined) {
    const chrome: { gap: HostOwnChromeGap | undefined } = { gap: "closed" };
    const openChrome = vi.fn(async () => {
      chrome.gap = starts();
    });
    const way = { openChrome } as unknown as HostOwnChrome["way"];
    const h = harness({ ownChrome: { ...person({ gap: () => chrome.gap }).ownChrome, way } });
    await h.browsers.forTask("t1").navigate({ url: NEWS });
    const site = "news.example";
    await h.browsers.requestHelp("t1", {
      site,
      reason: "The page needs your sign-in",
      after: "read the page",
      signIn: true,
    });
    const handle = { session: h.browsers.session, generation: 1 };
    const press = (act: "open" | "use") => h.browsers.grantOwnChrome("t1", handle, { site, act });
    const shown = () => {
      const fact = h.browsers.fact("t1");
      return fact?.state === "open"
        ? { line: chromeWords(fact, false), offer: fact.chrome?.offer }
        : undefined;
    };
    return { ...h, chrome, openChrome, press, shown };
  }
  const computer = HERE.this;

  it("says one thing of a Chrome whose extension did not answer in time, and offers it again once it does", async () => {
    const { chrome, changes, openChrome, press, shown, pages } = await asked(() => "no-extension");
    expect(shown()).toEqual({
      line: m.cardBrowserChromeOutClosed({ computer }),
      offer: { site: "news.example", act: "open" },
    });
    const told = changes.length;
    expect(await press("open")).toEqual({ ok: false, text: m.cardBrowserChromeAway() });
    expect(shown()).toEqual({ line: m.cardBrowserChromeOutAway({ computer }), offer: undefined });
    expect(changes.length).toBeGreaterThan(told);
    // The button pressed before still waits for the extension, and starts no second Chrome.
    expect(await press("open")).toEqual({ ok: false, text: m.cardBrowserChromeAway() });
    expect(openChrome).toHaveBeenCalledTimes(1);
    chrome.gap = undefined;
    expect(shown()).toEqual({ line: undefined, offer: { site: "news.example", act: "use" } });
    expect(await press("use")).toEqual({ ok: true });
    expect(places(pages)).toEqual(["fresh closed", "own"]);
  });

  it("says Chrome is closed, in the notice and the line, where it closed again or never started", async () => {
    const { press, shown } = await asked(() => "closed");
    expect(await press("open")).toEqual({ ok: false, text: m.cardBrowserChromeClosed() });
    expect(shown()).toEqual({
      line: m.cardBrowserChromeOutClosed({ computer }),
      offer: { site: "news.example", act: "open" },
    });
  });

  it("reads why Chrome takes no page at a press of Use, at Open again and at a tab's return", async () => {
    const away = { line: m.cardBrowserChromeOutAway({ computer }), offer: undefined };
    const use = await asked(() => undefined);
    use.chrome.gap = "no-extension";
    expect(await use.press("use")).toEqual({ ok: false, text: m.cardBrowserChromeAway() });
    expect(use.shown()).toEqual(away);
    use.browsers.stopByCaptain("t1");
    expect(await use.browsers.reopen("t1")).toEqual({ ok: true });
    expect(use.shown()).toEqual(away);

    let gap: HostOwnChromeGap | undefined;
    const held = harness({ ownChrome: person({ gap: () => gap }).ownChrome });
    await held.browsers.forTask("t1").navigate({ url: NEWS });
    const handle = { session: held.browsers.session, generation: 1 };
    await held.browsers.takeControl("t1", handle);
    gap = "no-extension";
    await held.browsers.returnControl("t1", handle);
    expect(held.browsers.fact("t1")).toMatchObject({ chrome: { state: "away" } });
  });
});

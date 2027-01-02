import {
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { refOf } from "../../../../tests/e2e/browserScript";
import { press, textOf, until } from "../../../../tests/helpers/chromeEngineSite";
import {
  builtExtension,
  ON_SCREEN,
  type OwnChromeRig,
  ownChromeProgram,
  ownChromeRig,
  ownChromeRigs,
  ownOpening,
} from "../../../../tests/helpers/ownChromeRig";
import {
  COOKIE,
  INBOX,
  LISTED,
  NEWS,
  serveOwnChromeSite,
  WAYS,
  web,
} from "../../../../tests/helpers/ownChromeSite";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { harness } from "../../../../tests/helpers/taskBrowserStandIn";
import type { HostBrowserPage, HostOwnChromeOpen } from "../../../core/host";
import {
  type Identity,
  identityOf,
  newIdentityKeys,
  openChannel,
} from "../../../shared/ownChrome/channel";
import { FILE_BYTES, type FromExtension } from "../../../shared/ownChrome/wire";
import { nativeFrame, nativeFrames } from "./nativeFrames";
import { OwnChromeLink } from "./ownChromeLink";

/**
 * A task's pages in the person's own Chrome (docs/task-browser.md, "The
 * person's own Chrome"), end to end: Chrome for Testing with the extension
 * built from this source, the relay Chrome itself starts, the app's engine
 * and the real `TaskBrowsers`, against a site that writes down all it is
 * asked. Infinitary's own browser is a stand-in, so whatever reaches the
 * site came from the person's Chrome.
 */

vi.setConfig({ testTimeout: 60_000 });
serveOwnChromeSite();
ownChromeRigs();

type Tab = { id: number; active: boolean; group?: string; url: string };

/** Every tab of the whole Chrome, as its person sees them. */
async function tabsOf(rig: OwnChromeRig): Promise<Tab[]> {
  const person = await rig.person();
  return JSON.parse(
    await person.inExtension<string>(`(async () => {
      const groups = new Map((await chrome.tabGroups.query({})).map((group) => [group.id, group.title]));
      const tabs = await chrome.tabs.query({});
      return JSON.stringify(tabs.map(({ id, active, groupId, url, pendingUrl }) => ({ id, active, group: groups.get(groupId), url: url || pendingUrl || "" })));
    })()`),
  );
}

/** The real task browsers over the rig, with what the person chose and every page either browser opened. */
function tasks(rig: OwnChromeRig, workingCopy?: string, ownWindow = false) {
  const yes = new Set<string>();
  const sites = [LISTED];
  const theirs: HostBrowserPage[] = [];
  const h = harness({
    timer: (ms, fn) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    max: 20,
    ...(workingCopy ? { workingCopy } : {}),
    ownChrome: {
      uses: () => true,
      asksFirst: () => sites,
      allowed: (taskId, site) => yes.has(`${taskId} ${site}`),
      title: (taskId) => `${taskId} Read the news`,
      ownWindow: () => ownWindow,
      host: {
        ready: rig.app.ready,
        gap: rig.app.gap,
        open: async (input: HostOwnChromeOpen) => {
          const page = await rig.app.open(input);
          theirs.push(page);
          return page;
        },
      },
    },
  });
  onTestFinished(() => h.browsers.closeAll());
  return { ...h, yes, sites, theirs, fresh: h.pages };
}

/** What the extension's button does on each of the task's tabs, as Chrome holds it. */
const buttonOf = async (rig: OwnChromeRig) =>
  (await rig.person()).inExtension<string>(`(async () => {
    const tabs = (await chrome.tabs.query({})).filter(({ groupId }) => groupId !== -1);
    const words = async ({ id }) =>
      (await chrome.action.isEnabled(id)) ? chrome.action.getTitle({ tabId: id }) : "off";
    const names = { [chrome.i18n.getMessage("takeControl")]: "take", [chrome.i18n.getMessage("returnControl")]: "return" };
    return (await Promise.all(tabs.map(words))).map((title) => names[title] ?? title).join();
  })()`);

const reachedTheBank = () => web.asked.filter((each) => each.includes(LISTED));
/** The sockets a page and its worker open last, so each is known to have run to its end. */
const ran = (...sockets: string[]) =>
  sockets.every((socket) => web.asked.includes(`socket news.example/${socket}`)) || undefined;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

it("is built as one folder Chrome loads, asking for no site, cookie or storage", async () => {
  const folder = await builtExtension();
  const manifest = JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8"));
  expect(readdirSync(folder).sort()).toEqual([
    "_locales",
    "manifest.json",
    manifest.background.service_worker,
  ]);
  expect(manifest.permissions.sort()).toEqual([
    "alarms",
    "debugger",
    "nativeMessaging",
    "tabGroups",
  ]);
  expect(
    Object.keys(manifest).filter((name) => /host|content|optional|external/.test(name)),
  ).toEqual([]);
});

describe.skipIf(!ownChromeProgram)("a task's pages in the person's own Chrome", () => {
  it("answer the existing browser commands from a background tab in the task's own group", async () => {
    const rig = await ownChromeRig({ site: web.port });
    await rig.startChrome();
    const copy = scratchDir("own-chrome-copy-");
    writeFileSync(join(copy, "notes.txt"), "the notes");
    writeFileSync(join(copy, "large.bin"), "");
    truncateSync(join(copy, "large.bin"), FILE_BYTES + 1);
    const { browsers, evidence, fresh } = tasks(rig, copy);
    const crew = browsers.forTask("T-1");
    const opened = await crew.navigate({ url: `${NEWS}/` });
    expect(opened.text).toContain("Today's news");
    const act = async (role: string, name: string, input: Parameters<typeof crew.act>[0]) => {
      const ref = refOf((await crew.inspect({ full: true })).text, role, name);
      if (!ref) throw new Error(`no ${name}`);
      const answer = await crew.act({ ...input, ref });
      expect(answer.refused, answer.text).toBeUndefined();
      return answer;
    };
    const reads = (words: string) =>
      until(async () => (await crew.inspect({ full: true })).text.includes(words) || undefined);

    const drive = async (name: string) => {
      await act("textbox", "Name", { action: "set", text: name });
      await act("button", "Save", { action: "click" });
      await reads(`Saved ${name}`);
      const shown = await crew.capture({ reason: "to see the form" });
      expect(shown.refused, shown.text).toBeUndefined();
    };
    await drive("Sam");
    await act("textbox", "Name", { action: "type", at: "cursor", text: " Jr" });
    await act("button", "Save", { action: "click" });
    await reads("Saved Sam Jr");
    await act("clickable", "Tonight", { action: "click" });
    await reads("Opened the row");
    await act("combobox", "Size", { action: "select", option: "Large" });
    await act("button", "Ask", { action: "click" });
    await reads("Answered false");
    await act("button", "Papers", { action: "click" });
    const large = await crew.act({ action: "upload", files: ["large.bin"] });
    expect(large.refused).toBe("refused");
    expect(large.text).toContain("at most 48 MB");
    await act("button", "Papers", { action: "click" });
    expect((await crew.act({ action: "upload", files: ["notes.txt"] })).refused).toBeUndefined();
    await reads("Got notes.txt the notes");
    await crew.capture({ fullPage: true, name: "whole", reason: "to see all of it" });
    const whole = readdirSync(join(evidence, "T-1")).find((name) => name.includes("whole"));
    // A PNG's height is its sixth word.
    expect(readFileSync(join(evidence, "T-1", whole ?? "")).readUInt32BE(20)).toBeGreaterThan(
      3_000,
    );

    await crew.navigate({ url: `${NEWS}/takes-no-file` });
    await act("button", "Papers", { action: "click" });
    const untaken = await crew.act({ action: "upload", files: ["notes.txt"] });
    expect(untaken.refused).toBe("refused");
    expect(untaken.text).toContain("did not take the files");
    await crew.navigate({ url: `${NEWS}/` });
    await act("link", "Next", { action: "click" });
    await reads("the next page");
    expect((await crew.navigate({ go: "back" })).text).toContain("Today's news");
    expect((await crew.navigate({ go: "forward" })).text).toContain("the next page");
    expect((await crew.navigate({ go: "reload" })).text).toContain("the next page");

    await crew.navigate({ url: `${NEWS}/asks` });
    await act("listbox", "Crust", { action: "select", option: "Deep" });
    await reads("Picked Deep");
    // Let go with no question drawn, which would bring the person's Chrome to the front.
    const away = await crew.navigate({ url: `${NEWS}/next` });
    expect(away.text).toContain("the next page");
    expect(away.text).toContain("beforeunload");
    await crew.navigate({ url: `${NEWS}/asks` });
    await reads("Left by the guard");

    const receipt = `receipt-${process.pid}-${Date.now()}.pdf`;
    await crew.navigate({ url: `${NEWS}/file/${receipt}` });
    const saved = join(evidence, "T-1", "downloads", receipt);
    await until(() => existsSync(saved) || undefined);
    expect(readFileSync(saved, "utf8")).toBe("a receipt");
    expect(readdirSync(rig.downloads)).toEqual([]);

    const tabs = await tabsOf(rig);
    expect(tabs.map(({ active, group }) => ({ active, group }))).toEqual([
      { active: true, group: undefined },
      { active: false, group: "T-1 Read the news" },
    ]);
    // The person puts the window away, and the task goes on.
    const person = await rig.person();
    const window = "chrome.windows.getLastFocused({ windowTypes: ['normal'] })";
    await person.inExtension(
      `${window}.then(({ id }) => chrome.windows.update(id, { state: "minimized" }))`,
    );
    // With no window drawn there is none to put away.
    if (process.env.INFINITARY_TEST_OWN_CHROME_WINDOW === "1")
      await until(
        async () =>
          (await person.inExtension<string>(`${window}.then(({ state }) => state)`)) ===
            "minimized" || undefined,
      );
    await crew.navigate({ url: `${NEWS}/` });
    await drive("Alex");
    expect(fresh).toEqual([]);
    // A stop leaves every tab the person's, out of the task's hands, and the task goes on elsewhere.
    browsers.stopByCaptain("T-1");
    await crew.navigate({ url: `${NEWS}/next` });
    expect(fresh).toHaveLength(1);
    expect(await tabsOf(rig)).toHaveLength(2);
  });

  it("are the person's own while they have control, in a window of the task's, and the task's again where they left it", async () => {
    const rig = await ownChromeRig({ site: web.port });
    await rig.startChrome();
    const { browsers, fresh, theirs } = tasks(rig, undefined, true);
    const crew = browsers.forTask("T-1");
    await crew.navigate({ url: `${NEWS}/` });
    const person = await rig.person();
    const windows = () =>
      person.inExtension<number>(
        "chrome.tabs.query({}).then((tabs) => new Set(tabs.map(({ windowId }) => windowId)).size)",
      );
    const driven = () =>
      person.inExtension<number>(
        "chrome.debugger.getTargets().then((all) => all.filter(({ attached, tabId }) => attached && tabId).length)",
      );
    expect(await windows()).toBe(2);
    // Chrome clears a tab's own button at each page it loads.
    await until(async () => (await buttonOf(rig)) === "take" || undefined);
    const handle = { session: browsers.session, generation: 1 };
    expect(await browsers.takeControl("T-1", handle)).toEqual({ ok: true });
    await until(async () => (await driven()) === 0 || undefined);
    // The person goes on in it; the task hears nothing and can send nothing.
    await person.inExtension(
      `chrome.tabs.query({}).then((tabs) => chrome.tabs.update(tabs.find(({ groupId }) => groupId !== -1).id, { url: "${NEWS}/next" }))`,
    );
    await until(
      async () => (await person.tabs()).some(({ url }) => url === `${NEWS}/next`) || undefined,
    );
    await until(async () => (await buttonOf(rig)) === "return" || undefined);
    expect(theirs[0]?.url()).toBe(`${NEWS}/`);
    expect((await crew.inspect({ full: true })).text).not.toContain("the next page");
    expect(await browsers.returnControl("T-1", handle)).toEqual({ ok: true });
    await until(
      async () => (await crew.inspect({ full: true })).text.includes("the next page") || undefined,
    );
    expect(await tabsOf(rig)).toHaveLength(2);
    expect(await driven()).toBe(1);
    expect(fresh).toEqual([]);
    // Turned off, nothing of the extension is left in Chrome and every tab is.
    browsers.stopByCaptain("T-1");
    await until(async () => (await driven()) === 0 || undefined);
    const extensions = async () =>
      (await person.send<{ extensions: unknown[] }>("Extensions.getExtensions")).extensions.length;
    expect(await extensions()).toBe(1);
    expect(await rig.app.removeExtension()).toBe(true);
    await until(async () => (await extensions()) === 0 || undefined);
    expect(await person.tabs()).toHaveLength(2);
  });

  it("open their links, windows and files as tabs and files of the task's own, and name what they cannot", async () => {
    const rig = await ownChromeRig({ site: web.port });
    await rig.startChrome();
    const downloads = scratchDir("own-chrome-files-");
    const { open, recorded } = await ownOpening({ popups: true, downloads });
    const page = await rig.app.open(open);
    await page.load(`${NEWS}/next`);
    expect(page.engine).toMatchObject({ kind: "chrome" });
    await expect(page.storage.read()).rejects.toThrow("gives no cookie and no storage");
    await page.load(`${NEWS}/ways`);
    await press(page, "Blank", "link");
    await press(page, "Window");
    await until(() => recorded.popups.length === 2 || undefined);
    // Chrome itself would open a tab no one holds for a click with a key held.
    const box = await page.box(
      (await page.nodes()).find(({ name, role }) => name === "Link" && role === "link")?.target ??
        0,
    );
    const at = {
      x: (box?.x ?? 0) + 5,
      y: (box?.y ?? 0) + 5,
      modifiers: process.platform === "darwin" ? 4 : 2,
    };
    for (const type of ["down", "up"] as const)
      await page.input({ kind: "pointer", type, ...at, button: "left", clickCount: 1 });
    await until(() => recorded.popups.length === 3 || undefined);
    expect(recorded.popups).toEqual([`${INBOX}?blank`, `${INBOX}?window`, `${INBOX}?link`]);
    await until(async () => (await tabsOf(rig)).length === 5 || undefined);
    expect((await tabsOf(rig)).slice(1).map(({ group }) => group)).toEqual(
      Array.from({ length: 4 }, () => "T-1 Read the page"),
    );
    await press(page, "Form to a new window");
    await until(() => recorded.refused.length === 1 || undefined);
    expect(recorded.refused).toEqual([{ kind: "form-window", url: INBOX }]);
    page.close();
    await until(async () => (await tabsOf(rig)).length === 1 || undefined);
  });

  it("never load a site listed to ask first, by any way a page has, until the task has a yes", async () => {
    const rig = await ownChromeRig({ site: web.port });
    await rig.startChrome();
    const { browsers, theirs, fresh, yes } = tasks(rig);
    const person = await rig.person();
    // The site already answers loads by its own worker, which needs no request.
    await person.send("Target.createTarget", { url: `https://mail.${LISTED}/serves-itself` });
    await until(async () => (await person.tabs()).some(({ title }) => title === "Installed"));
    web.asked.length = 0;

    const asked = await browsers.forTask("opens").navigate({ url: INBOX });
    expect(asked.text).toContain("wants to be asked before a task uses");
    expect(theirs).toHaveLength(0);

    const routes = WAYS.map(async ([role, name], at) => {
      const task = `way-${at}`;
      await browsers.forTask(task).navigate({ url: `${NEWS}/ways?${at}` });
      const page = theirs.find((each) => each.url() === `${NEWS}/ways?${at}`);
      if (!page) throw new Error(`${name} never opened there`);
      await press(page, name, role);
      await pause(700);
      return [name, (await browsers.forTask(task).inspect({})).text] as const;
    });
    for (const [name, text] of await Promise.all(routes)) {
      const stays = ["Blank", "Ping", "Window", "Form to a new window"].includes(name);
      // A page's own move goes on in Infinitary's own browser; anything else of it is refused where it is.
      expect(text.includes("is kept out of the captain's own Chrome"), name).toBe(!stays);
    }
    await browsers.forTask("parts").navigate({ url: `${NEWS}/parts` });
    await until(() => ran("socket", "worker-socket"));
    await browsers.forTask("patched").navigate({ url: `${NEWS}/patched` });
    await until(() => ran("patched-socket", "patched-worker"));
    const patched = theirs.find((each) => each.url() === `${NEWS}/patched`);
    // Presses with a key held: on a link only the page itself can see, and on
    // boxes the page makes buttons as they are pressed, in a form and a link.
    for (const [x, y] of [
      [20, 20],
      [420, 120],
      [420, 220],
    ] as const)
      for (const type of ["down", "up"] as const)
        await patched?.input({
          kind: "pointer",
          type,
          x,
          y,
          modifiers: process.platform === "darwin" ? 4 : 2,
          button: "left",
          clickCount: 1,
        });
    // Control, Shift and M, whose character is Enter's on a Mac, then Shift and Enter
    // on each other thing of a page in turn, which adds a line where one can be.
    await browsers.forTask("pressed").navigate({ url: `${NEWS}/pressed` });
    const pressed = theirs.find((each) => each.url() === `${NEWS}/pressed`);
    const enter = { key: "Enter", code: "Enter", keyCode: 13, modifiers: 8, text: "\r" };
    for (const { text, ...key } of [
      { key: "M", code: "KeyM", keyCode: 77, modifiers: 10, text: "\r" },
      ...Array.from({ length: 7 }, () => enter),
    ]) {
      await pressed?.input({ kind: "key", type: "down", ...key, text });
      await pressed?.input({ kind: "key", type: "up", ...key });
      await pause(100);
    }
    await until(() => ran("lines-1-1"));
    await pause(700);
    // What a page leaves to be sent as it goes.
    await browsers.forTask("patched").navigate({ url: `${NEWS}/next` });
    await pause(300);
    expect(reachedTheBank()).toEqual([]);
    expect(fresh.length).toBe(1 + WAYS.length - 4);

    yes.add(`goes-back ${LISTED}`);
    const back = browsers.forTask("goes-back");
    expect((await back.navigate({ url: INBOX })).text).toContain("your balance is 42");
    await back.navigate({ url: `${NEWS}/next` });
    expect(reachedTheBank().length).toBeGreaterThan(0);
    yes.clear();
    web.asked.length = 0;
    // Chrome shows its kept copy without asking the site; the task reads none of it.
    const kept = (await back.navigate({ go: "back" })).text;
    expect(kept).not.toContain("your balance");
    expect(kept).toContain("opening again in Infinitary's own browser");
    await until(() => fresh.length === 2 + WAYS.length - 4 || undefined);
    expect(reachedTheBank()).toEqual([]);
  });

  it("go on in Infinitary's own browser when Chrome is closed, has no extension or ended the task, and say why", async () => {
    const rig = await ownChromeRig({ site: web.port });
    const { browsers, fresh } = tasks(rig);
    const why = async (task: string) =>
      (await browsers.forTask(task).navigate({ url: `${NEWS}/next` })).text;
    expect(await why("closed")).toContain("the captain's own Chrome is not open");
    // No try of a task's starts it.
    await expect(rig.person()).rejects.toThrow("is not open");
    await rig.startChrome({ extension: false, gap: "no-extension" });
    expect(await why("bare")).toContain("extension is not answering");
    await rig.quitChrome();
    await rig.startChrome();
    expect(await why("ended")).toContain("in the captain's own Chrome");
    const person = await rig.person();
    await person.inExtension(
      "chrome.tabs.query({}).then((tabs) => chrome.tabs.remove(tabs.find(({ groupId }) => groupId >= 0).id))",
    );
    await until(() => browsers.fact("ended")?.state === "stopped" || undefined);
    expect(browsers.fact("ended")).toMatchObject({ stopped: "captain" });
    expect(await why("ended")).toContain("the captain stopped this task");
    await why("quits");
    // A form is on its way as the person quits: it is never sent again, and the task is not told it went through.
    const paying = browsers.forTask("quits");
    await paying.navigate({ url: `${NEWS}/pay` });
    const ref = refOf((await paying.inspect({ full: true })).text, "button", "Send");
    const sent = paying.act({ action: "click", ref: ref ?? "" });
    await until(() => web.asked.includes("news.example/never-answers") || undefined);
    await rig.quitChrome();
    expect((await sent).text).toContain("what it did is unknown");
    await until(() => browsers.fact("quits")?.state === "stopped" || undefined);
    expect(await why("quits")).toContain("the captain's own Chrome is not open");
    expect(fresh).toHaveLength(4);
    expect(web.asked.filter((each) => each.includes("/never-answers"))).toHaveLength(1);
  });

  it("are the only tabs the app reaches, and carry no cookie or storage to it", async () => {
    const seen: string[] = [];
    const rig = await ownChromeRig({
      site: web.port,
      between: (_from, message) => {
        seen.push(JSON.stringify(message));
        return [message];
      },
    });
    await rig.startChrome();
    const person = await rig.person();
    await person.send("Target.createTarget", { url: `${NEWS}/signed-in` });
    await until(() => web.asked.some((each) => each.includes("/signed-in")) || undefined);
    await rig.app.close();
    // The app's own end with nothing between the case and the extension's answers.
    const { link, heard } = await ownEnd(rig, await rig.identity());
    const [front, signedIn] = (await tabsOf(rig)).map(({ id }) => id);
    for (const tab of [front, signedIn, 9_999] as number[]) {
      for (const ask of [
        link.ask({ do: "command", tab, method: "Page.getFrameTree", params: {} }),
        link.ask({ do: "close", tab }),
        link.ask({ do: "show", tab }),
      ])
        await expect(ask).rejects.toThrow("not a tab of Infinitary's");
    }
    const { tab } = await link.ask<{ tab: number }>({ do: "open", task: "T-1", title: "T-1" });
    // The person drags their own tab into the task's group: it is still theirs.
    await person.inExtension(
      `chrome.tabs.get(${tab}).then(({ groupId }) => chrome.tabs.group({ tabIds: ${signedIn}, groupId }))`,
    );
    await expect(
      link.ask({ do: "command", tab: signedIn as number, method: "Page.getFrameTree", params: {} }),
    ).rejects.toThrow("not a tab of Infinitary's");
    // Chrome says the tab in front opened a new one, as of the person's own while they look at the
    // task's: theirs stays. A page has no such way, so the person's side opens it from the tab.
    await link.ask({ do: "show", tab });
    const blank = (await person.tabs()).find(({ url }) => url === "about:blank");
    const { sessionId } = await person.send<{ sessionId: string }>("Target.attachToTarget", {
      targetId: blank?.targetId,
      flatten: true,
    });
    const [, made] = await Promise.all([
      person.send(
        "Runtime.evaluate",
        { expression: `setTimeout(() => window.open("${NEWS}/next"), 100)`, userGesture: true },
        sessionId,
      ),
      person.inExtension<{ id: number; by: number }>(
        "new Promise((done) => chrome.tabs.onCreated.addListener(({ id, openerTabId }) => done({ id, by: openerTabId })))",
      ),
    ]);
    expect(made.by).toBe(tab);
    const command = (method: string, params: Record<string, unknown> = {}) =>
      link.ask({ do: "command", tab, method, params });
    for (const method of ["Page.enable", "Runtime.enable", "Network.enable"]) await command(method);
    await command("Fetch.enable", {
      patterns: [{ urlPattern: "*" }, { urlPattern: "*", requestStage: "Response" }],
    });
    link.listen(tab, {
      event: (method, params) => {
        heard.push(JSON.stringify([method, params]));
        if (method === "Fetch.requestPaused")
          void command("Fetch.continueRequest", { requestId: params.requestId }).catch(
            () => undefined,
          );
      },
      ended: () => undefined,
      pressed: () => undefined,
    });
    await command("Page.navigate", { url: `${NEWS}/signed-in` });
    await until(() => heard.some((each) => each.startsWith('["Page.loadEventFired')) || undefined);
    for (const [method, params] of [
      ["Network.getCookies", {}],
      ["Network.getAllCookies", {}],
      ["Storage.getCookies", {}],
      ["Network.getResponseBody", { requestId: "1" }],
      [
        "DOMStorage.getDOMStorageItems",
        { storageId: { securityOrigin: NEWS, isLocalStorage: true } },
      ],
      ["Runtime.evaluate", { expression: "localStorage.getItem('session')" }],
      ["Target.getTargets", {}],
    ] as const)
      await expect(command(method, params), method).rejects.toThrow("is not on the list");
    expect(web.asked).toContain("news.example/signed-in signed in");
    expect(heard.length).toBeGreaterThan(5);
    expect(heard.join()).not.toMatch(new RegExp(`${COOKIE}|seeded-in-storage`));
    expect(seen.join()).not.toContain(NEWS);
    // The app goes, and nothing of the task's stays.
    link.end();
    await until(async () => !(await tabsOf(rig)).some(({ id }) => id === tab) || undefined);
    expect((await tabsOf(rig)).map(({ id }) => id).sort()).toEqual(
      [front, signedIn, made.id].sort(),
    );
  });

  it("open for no end but the two that were joined, and none past a changed word", async () => {
    let changes = false;
    const said: unknown[] = [];
    let joined: string | undefined;
    const rig = await ownChromeRig({
      site: web.port,
      // The first extension is the one the person joined.
      trusts: (key) => {
        joined ??= key;
        return key === joined;
      },
      between: (from, message) => {
        if (from === "extension") said.push(message);
        const sealed = (message as { sealed?: string }).sealed;
        if (!changes || from !== "app" || !sealed) return [message];
        return [{ sealed: sealed.replace(/^./, (first) => (first === "A" ? "B" : "A")) }];
      },
    });
    await rig.startChrome();
    const { open } = await ownOpening();
    const page = await rig.app.open(open);
    await page.load(`${NEWS}/next`);
    expect(await textOf(page, "the next page")).toBeDefined();
    changes = true;
    await expect(page.load(`${NEWS}/`)).resolves.toMatchObject({ ok: false });
    expect(web.asked).not.toContain("news.example/");
    await until(async () => (await tabsOf(rig)).length === 1 || undefined);
    // A program says to the app all the extension said, then stands in for it with a key of its own.
    await until(() => !rig.app.ready() || undefined);
    await turnedAway(rig, (say) => {
      for (const message of said) say(message);
    });
    await turnedAway(rig, async (say, hear) => {
      const posing = openChannel({
        end: "extension",
        identity: await identityOf(await newIdentityKeys(false)),
        trusts: () => true,
        post: say,
        onOpen: () => undefined,
        onMessage: () => undefined,
        onRefused: () => undefined,
      });
      hear(posing.receive);
    });
    await rig.app.close();
    // Another program takes the app's place, and proves only that it is itself.
    const posing = await ownEnd(rig, await identityOf(await newIdentityKeys(false)));
    await expect(posing.link.ask({ do: "open", task: "T-1", title: "T-1" })).rejects.toThrow(
      "is gone",
    );
    expect(await tabsOf(rig)).toHaveLength(1);
  });

  it("work with an extension whose page scripts are older than the app's", async () => {
    const rig = await ownChromeRig({ site: web.port });
    // Its own text of one script answers something only that text would.
    const older = await builtExtension();
    const folder = scratchDir("own-chrome-older-");
    cpSync(older, folder, { recursive: true });
    const worker = join(folder, "worker.js");
    const text = readFileSync(worker, "utf8");
    expect(text).toContain('"document.title"');
    writeFileSync(worker, text.replace('"document.title"', '"document.title + \\" (older)\\""'));
    await rig.startChrome({ extension: folder });
    const { open } = await ownOpening();
    const page = await rig.app.open(open);
    expect(await page.load(NEWS)).toMatchObject({ ok: true });
    await until(() => page.title().endsWith("(older)") || undefined);
  });

  it.skipIf(!ON_SCREEN)(
    "open in the one Chrome profile that is on, of two the extension is in",
    async () => {
      const keys: string[] = [];
      let used = 0;
      const rig = await ownChromeRig({
        site: web.port,
        trusts: (key) => keys.includes(key) || keys.push(key) > 0,
        uses: (key) => key === keys[used],
      });
      await rig.startChrome();
      const person = await rig.person();
      const profileOfFirst = (await person.tabs())[0]?.browserContextId;
      await rig.openProfile("Profile 1");
      await until(() => rig.app.joined?.().length === 2 || undefined);
      const { browsers, fresh } = tasks(rig);
      const at = async (path: string) => {
        await browsers.forTask(path).navigate({ url: `${NEWS}/${path}` });
        return (await person.tabs()).find(({ url }) => url === `${NEWS}/${path}`)?.browserContextId;
      };
      const first = await at("first");
      used = 1;
      const second = await at("second");
      const profiles = (await person.tabs()).map(({ browserContextId }) => browserContextId);
      expect(first).toBe(profileOfFirst);
      expect(second).not.toBe(first);
      expect(new Set(profiles)).toEqual(new Set([first, second]));
      expect(fresh).toEqual([]);
    },
  );

  it("open in no Chrome whose extension this app was not joined to", async () => {
    const rig = await ownChromeRig({ trusts: () => false });
    await rig.startChrome({ gap: "not-trusted" });
    const { open } = await ownOpening();
    await expect(rig.app.open(open)).rejects.toThrow("not-trusted");
  });

  it("take no key that would let a page past a certificate Chrome refused", async () => {
    const rig = await ownChromeRig();
    await rig.startChrome();
    const { open } = await ownOpening();
    const page = await rig.app.open(open);
    const url = `https://localhost:${web.port}/next`;
    expect(await page.load(url)).toMatchObject({ ok: false });
    for (const key of "thisisunsafe")
      for (const type of ["down", "up"] as const)
        await page
          .input({
            kind: "key",
            type,
            key,
            code: `Key${key.toUpperCase()}`,
            keyCode: key.toUpperCase().charCodeAt(0),
            ...(type === "down" ? { text: key } : {}),
            modifiers: 0,
          })
          .catch(() => undefined);
    await pause(500);
    expect(web.asked).toEqual([]);
  });
});

/** A program in the extension's place, which the app lets go without opening a tab for it. */
async function turnedAway(
  rig: OwnChromeRig,
  act: (
    say: (message: unknown) => void,
    hear: (listener: (message: unknown) => void) => void,
  ) => void | Promise<void>,
): Promise<void> {
  const socket = connect(rig.socket);
  const gone = new Promise((done) => socket.once("close", done));
  const read = nativeFrames();
  let listener: (message: unknown) => void = () => undefined;
  socket.on("error", () => undefined);
  socket.on("data", (piece: Buffer) => {
    for (const message of read(piece)) listener(message);
  });
  await act(
    (message) => void (socket.writable && socket.write(nativeFrame(message))),
    (heard) => {
      listener = heard;
    },
  );
  await gone;
  expect(rig.app.ready()).toBe(false);
}

/** The app's end as a case holds it, once the extension in the rig's Chrome has found it. */
async function ownEnd(rig: OwnChromeRig, identity: Identity) {
  const heard: string[] = [];
  const server = createServer();
  const link = new Promise<OwnChromeLink & { end: () => void }>((done) => {
    server.once("connection", (socket) => {
      const read = nativeFrames();
      let open: OwnChromeLink | undefined;
      const channel = openChannel({
        end: "app",
        identity,
        trusts: () => true,
        post: (message) => void (socket.writable && socket.write(nativeFrame(message))),
        onOpen: (way) => {
          open = new OwnChromeLink(way);
          // The extension may have let this end go before its own proof was checked.
          if (socket.destroyed) open.close();
          done(Object.assign(open, { end: () => socket.destroy() }));
        },
        onMessage: (message) => open?.receive(message as FromExtension),
        onRefused: () => socket.destroy(),
      });
      socket.on("data", (piece: Buffer) => {
        for (const message of read(piece)) channel.receive(message);
      });
      socket.on("error", () => undefined);
      socket.on("close", () => open?.close());
    });
  });
  await new Promise<void>((done) => server.listen(rig.socket, done));
  onTestFinished(() => void server.close());
  await pause(200);
  await rig.lookAgain();
  return { link: await link, heard };
}

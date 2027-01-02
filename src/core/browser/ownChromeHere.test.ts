import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { ASKS_FIRST_MAX, type OwnChromeView } from "@shared/ownChrome/setting";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  type HostOwnChrome,
  type HostOwnChromeGap,
  HostOwnChromeRefused,
  type HostOwnChromeWay,
} from "../host";
import { OwnChromeHere } from "./ownChromeHere";
import type { TaskBrowsers } from "./taskBrowsers";

/**
 * The person's choice about their own Chrome on one computer
 * (docs/task-browser.md, "The person's own Chrome"): off until they turn it
 * on, one record that outlives the app, and a way to Chrome only while the
 * switch is on and no organization says no. The rules across every order of
 * steps are in `ownChromeHere.bounded.test.ts`.
 */

function here(file = join(scratchDir("infinitary-own-chrome-"), "own-chrome.json")) {
  const asked: string[] = [];
  let trusts: ((key: string) => boolean) | undefined;
  let uses: ((key: string) => boolean) | undefined;
  const world = {
    gap: "closed" as HostOwnChromeGap | undefined,
    cannot: undefined as ReturnType<HostOwnChromeWay["cannot"]>,
    organization: false,
    removes: true,
    fails: false as boolean | "no-key",
    fresh: undefined as boolean | undefined,
    project: null as string | null,
    /** The extensions joined now, each by its key. */
    joined: [] as string[],
  };
  const choice = new OwnChromeHere({
    file,
    own: {
      open: () => Promise.reject(new Error("no tab here")),
      ready: () => world.joined.some((key) => uses?.(key)),
      gap: async () => (world.joined.some((key) => uses?.(key)) ? undefined : world.gap),
      joined: () => world.joined,
      version: () => "143.0.1",
      way: {
        cannot: () => world.cannot,
        start: async (by) => {
          asked.push("start");
          world.fresh = by.fresh;
          if (world.fails === "no-key") world.gap = "no-key";
          if (world.fails)
            throw world.fails === "no-key"
              ? new HostOwnChromeRefused("no-key")
              : new Error("no folder");
          trusts = by.trusts;
          uses = by.uses;
        },
        stop: async ({ remove }) => {
          asked.push(remove ? "stop and remove" : "stop");
          return world.removes;
        },
        remove: async (key) => {
          asked.push(`remove ${key}`);
          world.joined = world.joined.filter((each) => each !== key);
        },
        showStore: async () => {
          asked.push("store");
        },
        openChrome: async () => {
          asked.push("open Chrome");
        },
      },
    } as HostOwnChrome,
    off: () => world.organization,
    project: () => world.project,
    title: (taskId) => taskId,
    keyLookMs: 5,
    browsers: () =>
      ({
        ownChromeHeard: () => undefined,
        ownChromeOff: () => asked.push("tasks let go"),
        ownChromeChanged: async () => undefined,
      }) as unknown as TaskBrowsers,
  });
  const extensionSays = (key: string) => {
    const trusted = trusts?.(key);
    world.gap = "no-extension";
    if (trusted) world.joined.push(key);
    return trusted;
  };
  return { asked, world, choice, file, extensionSays };
}

const viewOf = (changed: { ok: boolean; view?: OwnChromeView }) => {
  if (!changed.view) throw new Error(JSON.stringify(changed));
  return changed.view;
};

describe("the person's own Chrome on one computer", () => {
  it("is off until they turn it on, and no task uses it before its extension proved itself", async () => {
    const one = here();
    expect(await one.choice.view()).toMatchObject({ on: false, tabs: "group", useOn: null });
    await one.choice.open();
    expect(one.asked).toEqual([]);
    expect(viewOf(await one.choice.change({ kind: "on" })).link).toBe("waiting");
    expect(one.asked).toEqual(["start", "store"]);
    expect(one.choice.choice.uses("t1")).toBe(false);
    expect(one.extensionSays("first")).toBe(true);
    expect(one.extensionSays("another")).toBe(false);
    expect(one.choice.choice.uses("t1")).toBe(true);
    expect(await one.choice.view()).toMatchObject({ link: "connected", version: "143.0.1" });
  });

  it("keeps the choice across a restart, and starts the way again only where it was on", async () => {
    const one = here();
    await one.choice.change({ kind: "on" });
    one.extensionSays("first");
    await one.choice.change({ kind: "tabs", tabs: "window" });
    one.choice.choice.stop("t1");
    const next = here(one.file);
    expect(next.choice.choice.uses("t1")).toBe(false);
    await next.choice.open();
    expect(next.asked).toEqual(["start"]);
    expect(next.choice.choice.uses("t1")).toBe(true);
    expect(next.choice.choice.ownWindow()).toBe(true);
    expect(next.choice.choice.stopped("t1")).toBe(true);
    await next.choice.change({ kind: "off" });
    const last = here(one.file);
    await last.choice.open();
    expect(last.asked).toEqual([]);
  });

  it("reads a record it cannot read as off", async () => {
    const one = here();
    writeFileSync(one.file, '{"version":1,"on":"yes"}');
    const next = here(one.file);
    await next.choice.open();
    expect(next.asked).toEqual([]);
    expect((await next.choice.view()).on).toBe(false);
  });

  it("turns off on disk before the tasks let go, and says when the extension stayed in a closed Chrome", async () => {
    const one = here();
    await one.choice.change({ kind: "on" });
    one.extensionSays("first");
    one.asked.length = 0;
    one.world.removes = false;
    expect(viewOf(await one.choice.change({ kind: "off" }))).toMatchObject({
      on: false,
      left: true,
    });
    expect(one.asked).toEqual(["tasks let go", "stop and remove"]);
    expect(JSON.parse(readFileSync(one.file, "utf8"))).toMatchObject({ on: false });
  });

  it("uses it only for the projects ticked under Use on", async () => {
    const one = here();
    await one.choice.change({ kind: "on" });
    one.extensionSays("first");
    await one.choice.change({ kind: "use-on", projects: ["web"] });
    expect(one.choice.choice.uses("t1")).toBe(false);
    one.world.project = "web";
    expect(one.choice.choice.uses("t1")).toBe(true);
    await one.choice.change({ kind: "use-on", projects: [] });
    expect(one.choice.choice.uses("t1")).toBe(false);
  });

  it("keeps the sites that ask first by name, and a task's yes whatever the list says after it", async () => {
    const one = here();
    const put = (site: string, ask = true) => one.choice.change({ kind: "ask-first", site, ask });
    expect(viewOf(await put("https://Harbor-Bank.example/login")).asksFirst).toEqual([
      "harbor-bank.example",
    ]);
    expect(await put("not a site")).toMatchObject({ ok: false });
    one.choice.choice.allow("t1", ["harbor-bank.example"]);
    await put("harbor-bank.example");
    expect(one.choice.choice.allowed("t1", "harbor-bank.example")).toBe(true);
    await put("harbor-bank.example", false);
    await put("harbor-bank.example");
    expect(one.choice.choice.allowed("t1", "harbor-bank.example")).toBe(true);
    for (let at = 1; at < ASKS_FIRST_MAX; at += 1) await put(`site${at}.example`);
    expect(await put("one-more.example")).toMatchObject({ ok: false });
  });

  // The approved plan: "Added to two, Settings lists both, each with its own switch and a label you give."
  it("lists each Chrome profile the person added the extension to, and uses only the one that is on", async () => {
    const one = here();
    await one.choice.change({ kind: "on" });
    one.extensionSays("home");
    expect(one.extensionSays("work")).toBe(false);
    one.asked.length = 0;
    expect(viewOf(await one.choice.change({ kind: "add-profile" })).adding).toBe(true);
    expect(one.asked).toEqual(["store"]);
    expect(one.extensionSays("work")).toBe(true);
    expect(one.extensionSays("another")).toBe(false);
    const named = viewOf(await one.choice.change({ kind: "name-profile", id: 2, name: " Work " }));
    expect(named.adding).toBeUndefined();
    expect(named.profiles).toEqual([
      { id: 1, on: true, open: true },
      { id: 2, name: "Work", on: false, open: true },
    ]);
    const before = one.choice.choice.profile();
    one.asked.length = 0;
    const switched = viewOf(await one.choice.change({ kind: "use-profile", id: 2, on: true }));
    expect(switched.profiles?.map(({ on }) => on)).toEqual([false, true]);
    expect(one.asked).toEqual(["tasks let go"]);
    expect(one.choice.choice.profile()).not.toBe(before);

    one.world.joined = ["home"];
    expect((await one.choice.view()).link).toBe("other-profile");
    await one.choice.change({ kind: "use-profile", id: 2, on: false });
    expect((await one.choice.view()).link).toBe("no-profile");
    expect(one.choice.choice.uses("t1")).toBe(false);
    one.asked.length = 0;
    const left = viewOf(await one.choice.change({ kind: "remove-profile", id: 1 }));
    expect(one.asked).toEqual(["remove home"]);
    expect(left.profiles).toEqual([{ id: 2, name: "Work", on: false, open: false }]);
    expect(here(one.file).choice.choice.profile()).toBeUndefined();
  });

  it("says the extension stayed where one profile of two was not open as it turned off", async () => {
    const one = here();
    await one.choice.change({ kind: "on" });
    one.extensionSays("home");
    await one.choice.change({ kind: "add-profile" });
    one.extensionSays("work");
    one.world.joined = ["home"];
    expect(viewOf(await one.choice.change({ kind: "off" }))).toMatchObject({
      on: false,
      left: true,
    });
  });

  it("takes an extension added again in place of the one that no longer answers", async () => {
    const one = here();
    await one.choice.change({ kind: "on" });
    one.extensionSays("first");
    one.world.joined = [];
    await one.choice.change({ kind: "on" });
    expect(one.extensionSays("first")).toBe(true);
    one.world.joined = [];
    await one.choice.change({ kind: "on" });
    expect(one.extensionSays("again")).toBe(true);
    expect((await one.choice.view()).profiles).toMatchObject([{ on: true, open: true }]);
  });

  it("never turns on against the organization, without Chrome, or before the extension is listed", async () => {
    const one = here();
    one.world.organization = true;
    expect(await one.choice.change({ kind: "on" })).toMatchObject({ ok: false });
    expect((await one.choice.view()).organization).toBe(true);
    one.world.organization = false;
    for (const cannot of ["no-chrome", "not-listed"] as const) {
      one.world.cannot = cannot;
      expect(await one.choice.change({ kind: "on" })).toMatchObject({ ok: false });
    }
    expect(one.asked).toEqual([]);
  });

  it("keeps the home organization's no while the home is out of reach", async () => {
    const one = here();
    await one.choice.change({ kind: "on" });
    one.extensionSays("first");
    await one.choice.homeSaid(true);
    expect(one.choice.choice.uses("t1")).toBe(false);
    const next = here(one.file);
    await next.choice.open();
    expect(next.asked).toEqual([]);
    await next.choice.homeSaid(false);
    expect(next.asked).toEqual(["start"]);
    expect(next.choice.choice.uses("t1")).toBe(true);
  });

  it("stays off and says so when the way to Chrome cannot be made", async () => {
    const one = here();
    one.world.fails = true;
    expect(await one.choice.change({ kind: "on" })).toMatchObject({ ok: false });
    expect((await one.choice.view()).on).toBe(false);
  });

  // docs/task-browser.md, "The app's key": a locked store holds the key back, and no new one takes its place.
  it("waits for the computer's secret store to open, and says so", async () => {
    const one = here();
    one.world.fails = "no-key";
    expect(await one.choice.change({ kind: "on" })).toEqual({
      ok: false,
      text: m.settingsOwnChromeNoKey(),
    });
    expect(one.world.fresh).toBe(true);
    one.world.fails = false;
    await one.choice.change({ kind: "on" });
    one.extensionSays("first");

    const next = here(one.file);
    next.world.fails = "no-key";
    await next.choice.open();
    expect(next.world.fresh).toBe(false);
    expect(await next.choice.view()).toMatchObject({ on: true, link: "no-key" });
    next.world.fails = false;
    next.world.gap = "closed";
    const tried = next.asked.length;
    await expect.poll(() => next.asked.length).toBeGreaterThan(tried);
    next.extensionSays("first");
    expect((await next.choice.view()).link).toBe("connected");
  });
});

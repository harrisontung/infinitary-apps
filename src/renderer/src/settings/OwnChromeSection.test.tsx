import * as m from "@shared/i18n/messages.generated";
import type { OwnChromeView } from "@shared/ownChrome/setting";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  drawnChange,
  OwnChromeComputerView,
  ownChromeCannotHoldOf,
  ownChromeLabelOf,
  ownChromeStatusOf,
} from "./OwnChromeSection";

/**
 * Settings' Your own Chrome (docs/task-browser.md, "The person's own
 * Chrome"): one switch per computer, what narrows it only while it is on,
 * and one line that says what it does now.
 */

const OFF: OwnChromeView = { on: false, useOn: null, tabs: "group", asksFirst: [] };
const ON: OwnChromeView = { ...OFF, on: true, link: "connected", version: "143.0.7499.4" };
const NAMES = new Map([
  ["web", "Web shop"],
  ["app", "Phone app"],
]);

const render = (view: OwnChromeView) =>
  renderToStaticMarkup(
    <OwnChromeComputerView
      view={view}
      computer="Kitchen Mac"
      projects={{ names: NAMES, offered: [] } as never}
      press={async () => true}
      errorOf={() => undefined}
      workingOf={() => false}
    />,
  );

describe("the person's own Chrome, in Settings", () => {
  it("shows only the switch while it is off, and what narrows it while it is on", () => {
    const off = render(OFF);
    expect(off).toContain(m.settingsOwnChromeOff().replace(/'/g, "&#x27;"));
    expect(off).not.toContain("data-own-chrome-tabs");
    const on = render({ ...ON, asksFirst: ["harbor-bank.example"] });
    expect(on).toContain('data-own-chrome-site="harbor-bank.example"');
    expect(on).toContain('<option value="group" selected="">');
    expect(on).toContain("data-own-chrome-use-on");
    expect(on).not.toContain("data-own-chrome-add-again");
  });

  it("offers Add to Chrome again only while the extension is still to be added", () => {
    for (const [link, offered] of [
      ["waiting", true],
      ["no-extension", true],
      ["not-trusted", true],
      ["closed", false],
      ["other-version", false],
      ["no-profile", true],
    ] as const)
      expect(render({ ...ON, link }).includes("data-own-chrome-add-again"), link).toBe(offered);
  });

  it("lists Chrome profiles only where there is one to choose, each with its name and switch", () => {
    const home = { id: 1, on: true, open: true };
    const one = render({ ...ON, profiles: [home] });
    expect(one).toContain("data-own-chrome-add-profile");
    expect(one).not.toContain("data-own-chrome-profile=");
    const work = { id: 2, name: "Work", on: false, open: false };
    const two = render({ ...ON, profiles: [home, work] });
    expect(two.match(/data-own-chrome-profile=/g)).toHaveLength(2);
    expect(two).toContain(m.settingsOwnChromeProfileUse({ profile: "Work" }));
    expect(two).toContain(m.settingsOwnChromeProfileUse({ profile: "Profile 1" }));
    expect(
      drawnChange({ ...ON, profiles: [home, work] }, { kind: "use-profile", id: 2, on: true })
        .profiles,
    ).toEqual([
      { ...home, on: false },
      { ...work, on: true },
    ]);
  });

  // docs/managed-policy.md: the organization's no shows as its own, and nothing under it can be changed.
  it("says the organization turned it off, whatever the switch was", () => {
    const view: OwnChromeView = { ...ON, organization: true };
    expect(ownChromeLabelOf(view)).toBe(m.settingsPolicyHeading());
    const html = render(view);
    expect(html).toContain(m.settingsOwnChromeOrganization());
    expect(html).not.toContain("data-own-chrome-tabs");
  });

  it("says in one line what the choice does now", () => {
    const say = (view: Partial<OwnChromeView>) =>
      ownChromeStatusOf({ ...ON, ...view }, "Kitchen Mac", NAMES);
    expect(say({})).toBe(m.settingsOwnChromeAll({ computer: "Kitchen Mac" }));
    expect(say({ asksFirst: ["a.example"] })).toBe(
      m.settingsOwnChromeAskOne({ site: "a.example" }),
    );
    expect(say({ asksFirst: ["a.example", "b.example"] })).toBe(m.settingsOwnChromeAskSome());
    expect(say({ useOn: ["web"] })).toBe(m.settingsOwnChromeProjects({ projects: "Web shop" }));
    expect(say({ useOn: [] })).toBe(m.settingsOwnChromeProjectsNone());
    expect(say({ link: "closed" })).toBe(m.settingsOwnChromeClosed({ computer: "Kitchen Mac" }));
    expect(say({ link: "no-key" })).toBe(m.settingsOwnChromeNoKey());
    expect(say({ on: false, left: true })).toBe(m.settingsOwnChromeLeft());
    expect(say({ on: false, cannot: "not-listed" })).toBe(m.settingsOwnChromeNotListed());
    expect(ownChromeLabelOf(ON)).toBe(m.settingsOwnChromeLabelConnected({ version: "143" }));
  });

  // docs/task-browser.md, "The app's key": where other programs can read the key, the consent says so.
  it("says in the consent where other programs can read the app's key", () => {
    expect(ownChromeCannotHoldOf(OFF)).not.toContain(m.settingsOwnChromeCannotHoldKey());
    expect(ownChromeCannotHoldOf({ ...OFF, keyOpen: true })).toContain(
      m.settingsOwnChromeCannotHoldKey(),
    );
  });

  it("draws a press at once, except Add to Chrome, which only the computer can answer", () => {
    expect(drawnChange(OFF, { kind: "on" })).toEqual(OFF);
    expect(drawnChange(ON, { kind: "off" })).toEqual(OFF);
    const listed = drawnChange(ON, { kind: "ask-first", site: "https://b.example/x", ask: true });
    expect(listed.asksFirst).toEqual(["b.example"]);
    expect(
      drawnChange(listed, { kind: "ask-first", site: "b.example", ask: false }).asksFirst,
    ).toEqual([]);
  });
});

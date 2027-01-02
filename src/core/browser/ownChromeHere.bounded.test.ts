import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { flush, harness } from "../../../tests/helpers/taskBrowserStandIn";
import type { HostOwnChrome, HostOwnChromeWay } from "../host";
import { OwnChromeHere } from "./ownChromeHere";

/**
 * The rules (docs/task-browser.md, "The person's own Chrome"): a task whose
 * use of the person's own Chrome they stopped, in any of the five ways, has no
 * tab there again until their yes on its card; while the switch or the
 * organization has it off, no task has one; and of two Chrome profiles, no
 * task has a tab in one that is off.
 *
 * Every order of `STEPS` of the steps below after a page opened in the
 * person's Chrome, on the real record, its file and the real browsers over
 * the stand-in host: once with each step settled, and, for one step fewer,
 * with the next begun while the last still opens its tab, after such a page
 * and from nothing.
 */

const STEPS = 4;
const PAGE = "https://news.example/today";

const EVENTS = [
  "the task opens a page",
  "the person presses Cancel in Chrome or closes its tab",
  "the person presses Stop browser",
  "the person turns the switch off",
  "the person turns the other Chrome profile on",
  "the person adds the extension again",
  "the extension is removed",
  "the person says yes on the task's card",
  "the organization turns it off",
  "the organization lets it be",
  "the app starts again",
] as const;
type Event = (typeof EVENTS)[number];

function orders(length: number): Event[][] {
  return length === 0
    ? [[]]
    : orders(length - 1).flatMap((order) => EVENTS.map((event) => [...order, event]));
}

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await flush();
};

async function run(file: string, order: readonly Event[], settled: boolean, from: boolean) {
  const wrong: string[] = [];
  let organization = false;
  let on = true;
  /** What the rule says, worked out from the steps alone. */
  let mayReturn = true;
  let returned = false;
  let trusts: ((key: string) => boolean) | undefined;
  let extensions = 1;
  /** The profile on, as the steps alone leave it, and the one each page opened in. */
  let profile: number | undefined;
  const openedIn = new Map<object, number | undefined>();
  const begun: (number | undefined)[] = [];
  /** Unsettled, every tab is still opening until the last step is under way. */
  let opens = () => {};
  const opened = settled || from ? flush() : new Promise<void>((resolve) => (opens = resolve));

  const begin = () => {
    const way: HostOwnChromeWay = {
      cannot: () => undefined,
      start: async (asked) => {
        trusts = asked.trusts;
        asked.trusts(`key ${extensions}`);
      },
      stop: async () => {
        trusts = undefined;
        return true;
      },
      remove: async () => undefined,
      showStore: async () => {
        trusts?.(`key ${extensions}`);
      },
      openChrome: async () => undefined,
    };
    const h = harness({
      holdOpen: () => {
        begun.push(profile);
        return settled || from ? flush() : opened;
      },
      ownChrome: {
        uses: (taskId) => here.choice.uses(taskId),
        asksFirst: () => here.choice.asksFirst(),
        allowed: (taskId, site) => here.choice.allowed(taskId, site),
        title: (taskId) => taskId,
        profile: () => here.choice.profile(),
        ownWindow: () => false,
        stopped: (taskId) => here.choice.stopped(taskId),
        stop: (taskId) => here.choice.stop(taskId),
        allow: (taskId, sites) => here.choice.allow(taskId, sites),
        refuse: (taskId, sites, was) => here.choice.refuse(taskId, sites, was),
        forget: (taskId) => here.choice.forget(taskId),
      },
    });
    const here = new OwnChromeHere({
      file,
      own: {
        ready: () => trusts !== undefined,
        gap: async () => undefined,
        way,
      } as HostOwnChrome,
      off: () => organization,
      project: () => null,
      title: (taskId) => taskId,
      browsers: () => h.browsers,
    });
    // A page placed there against the rule is wrong even if it closes at once.
    const push = h.pages.push.bind(h.pages);
    h.pages.push = (...pages) => {
      if (settled && pages.some((page) => page.inOwnChrome) && !(mayReturn && on && !organization))
        wrong.push("a page opened in the person's Chrome against the rule");
      for (const page of pages) openedIn.set(page, begun.shift());
      return push(...pages);
    };
    return { ...h, here };
  };
  let app = begin();
  await app.here.change({ kind: "on" });
  extensions += 1;
  await app.here.change({ kind: "add-profile" });
  profile = 1;
  if (from) await app.browsers.forTask("t1").navigate({ url: PAGE });
  await settle();
  const live = () => app.pages.filter((page) => page.inOwnChrome && !page.closed);
  if (from && live().length !== 1) wrong.push("the first page did not open in the person's Chrome");

  /** A stop counts for a task that was there when it came. */
  const stops = () => {
    if (live().length > 0) mayReturn = false;
  };
  const steps: Record<Event, () => unknown> = {
    "the task opens a page": () => app.browsers.forTask("t1").navigate({ url: PAGE }),
    "the person presses Cancel in Chrome or closes its tab": () => {
      stops();
      for (const page of live()) page.inOwnChrome?.onStopped();
    },
    "the person presses Stop browser": () => {
      stops();
      app.browsers.stopByCaptain("t1");
    },
    "the person turns the switch off": () => {
      stops();
      on = false;
      return app.here.change({ kind: "off" });
    },
    "the person turns the other Chrome profile on": async () => {
      const { profiles } = await app.here.view();
      const other = profiles?.find(({ on }) => !on);
      if (!other) return;
      stops();
      profile = other.id;
      await app.here.change({ kind: "use-profile", id: other.id, on: true });
    },
    "the person adds the extension again": () => {
      extensions += 1;
      if (!on) profile = 1;
      on ||= !organization;
      return app.here.change({ kind: "on" });
    },
    "the extension is removed": () => {
      const there = live().map((page) => page.inOwnChrome?.group.task ?? "");
      if (there.length > 0) mayReturn = false;
      app.browsers.ownChromeRemoved(there);
    },
    "the person says yes on the task's card": async () => {
      const asked = await app.browsers.requestHelp("t1", {
        site: "news.example",
        reason: "sign in",
        after: "read it",
      });
      if (!asked.ok) return;
      const was = mayReturn;
      mayReturn = true;
      const said = await app.browsers.grantOwnChrome("t1", asked.handle, {
        site: "news.example",
        act: "use",
      });
      if (said.ok && !was) returned = true;
      // A yes that opened nothing leaves the stop as it was.
      if (!said.ok && !live().length) mayReturn &&= was;
      if (!said.ok) await app.browsers.forTask("t1").close({ withdraw: true });
    },
    "the organization turns it off": () => {
      organization = true;
      return app.here.policyChanged();
    },
    "the organization lets it be": () => {
      organization = false;
      return app.here.policyChanged();
    },
    "the app starts again": async () => {
      app.browsers.closeAll();
      app = begin();
      await app.here.open();
    },
  };
  const check = (after: string) => {
    if (live().length === 0) return;
    if (!mayReturn) wrong.push(`${after}: back in the person's Chrome with no yes`);
    if (!on) wrong.push(`${after}: there with the switch off`);
    if (live().some((page) => openedIn.get(page) !== profile))
      wrong.push(`${after}: there in a Chrome profile that is off`);
    if (organization) wrong.push(`${after}: there with the organization's no`);
  };
  for (const step of order) {
    const done = Promise.resolve(steps[step]()).catch((error: unknown) =>
      wrong.push(String(error)),
    );
    if (settled) {
      await done;
      await settle();
      check(step);
    } else if (!from) await settle();
    else for (let turn = 0; turn < 20; turn += 1) await undefined;
  }
  await settle();
  opens();
  await settle();
  await settle();
  if (settled || order.at(-1) !== "the person says yes on the task's card") check("the end");
  app.browsers.closeAll();
  return { wrong, returned };
}

it.each([
  ["each settled", true, STEPS, true],
  ["the next begun while the last still opens", false, STEPS - 1, true],
  ["the next begun while the first page still opens", false, STEPS - 1, false],
] as const)(
  "keeps a stopped task out of the person's Chrome until their yes on its card, in every order of steps, %s",
  async (_how, settled, steps, from) => {
    const failures: string[] = [];
    let returned = 0;
    const scratch = scratchDir("infinitary-own-chrome-");
    for (const [at, order] of orders(steps).entries()) {
      const one = await run(join(scratch, `${at}.json`), order, settled, from);
      if (one.wrong.length > 0) failures.push(`${order.join(" > ")}: ${one.wrong.join("; ")}`);
      if (one.returned) returned += 1;
    }
    expect(failures.slice(0, 10)).toEqual([]);
    // The orders do bring a stopped task back on that yes, where its page had time to open.
    if (settled) expect(returned).toBeGreaterThan(10);
  },
  60_000,
);

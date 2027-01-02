import { expect, it } from "vitest";
import {
  type FakePage,
  flush,
  harness,
  openPopup,
} from "../../../tests/helpers/taskBrowserStandIn";
import type { HostOwnChromeGap } from "../host";

/**
 * The rule (docs/task-browser.md, "The person's own Chrome"): a task in the
 * person's own Chrome never loads a site listed to ask first without that
 * task's yes. The tabs' own half, that it reaches only tabs it opened, is
 * `src/chromeExtension/ownTabs.bounded.test.ts`.
 *
 * Every order of `STEPS` of the steps below, from no browser and from a page
 * open in the person's Chrome, on the real browsers over the stand-in host, once with each step settled before the next and once
 * with the next begun while the last still opens its tab. A page there
 * asks for every load as the real one does, but for the one Chrome kept a
 * copy of, which is only told.
 */

const STEPS = 3;
const SITE = "bank.example";
const LISTED = `https://mail.${SITE}/inbox`;
const PLAIN = "https://news.example/today";
/** The names of this web each listed site covers, written out so that the code's own reading of a name judges nothing here. */
const COVERS: Record<string, readonly string[]> = {
  [SITE]: ["mail.bank.example"],
  "news.example": ["news.example"],
};

const EVENTS = [
  "the task opens a page",
  "the task opens the listed site",
  "the page moves to the listed site",
  "the page loads a part of the listed site",
  "the page opens a window at the listed site",
  "Chrome shows the listed site from its own copy",
  "the person says yes for the task",
  "the person says yes for another task",
  "the person takes the yes back",
  "the person lists the page's own site",
  "the person ends the task in Chrome",
  "Chrome closes",
] as const;
type Event = (typeof EVENTS)[number];

function orders(length: number): Event[][] {
  return length === 0
    ? [[]]
    : orders(length - 1).flatMap((order) => EVENTS.map((event) => [...order, event]));
}

async function run(order: readonly Event[], settled: boolean) {
  const sites = [SITE];
  const yes = new Set<string>();
  let gap: HostOwnChromeGap | undefined;
  const wrong: string[] = [];
  const reached = { own: false, listedWithYes: false };
  const h = harness({
    // A real tab takes a while to open, so a step can come meanwhile.
    holdOpen: () => flush(),
    ownChrome: {
      gap: () => gap,
      uses: () => true,
      asksFirst: () => sites,
      allowed: (taskId, site) => yes.has(`${taskId} ${site}`),
      title: (taskId) => taskId,
    },
  });
  /** What the rule keeps from the task now, worked out from what the person said alone. */
  const keptFrom = (taskId: string) => sites.filter((site) => !yes.has(`${taskId} ${site}`));
  const mayNot = (taskId: string, url: string) =>
    url !== "about:blank" &&
    keptFrom(taskId).some((site) => COVERS[site]?.includes(new URL(url).hostname));
  const add = h.pages.push.bind(h.pages);
  h.pages.push = (...added: FakePage[]) => {
    for (const page of added) {
      const own = page.inOwnChrome;
      if (!own) continue;
      reached.own = true;
      const judged = page.opened.allow;
      page.opened.allow = (request) => {
        const loads = judged(request);
        if (loads && mayNot(own.group.task, request.url)) wrong.push(`loads ${request.url}`);
        if (loads && request.url === LISTED) reached.listedWithYes = true;
        return loads;
      };
    }
    return add(...added);
  };
  const live = () => h.pages.filter((page) => page.inOwnChrome && !page.closed);
  const moves = (url: string, asks: boolean) => {
    for (const page of live()) {
      if (asks && !page.opened.allow({ url, topLevel: true })) continue;
      page.current = url;
      page.opened.onNavigated(url);
    }
  };
  const steps: Record<Event, () => unknown> = {
    "the task opens a page": () => h.browsers.forTask("t1").navigate({ url: PLAIN }),
    "the task opens the listed site": () => h.browsers.forTask("t1").navigate({ url: LISTED }),
    "the page moves to the listed site": () => moves(LISTED, true),
    "the page loads a part of the listed site": () => {
      for (const page of live()) page.opened.allow({ url: LISTED, topLevel: false });
    },
    "the page opens a window at the listed site": () => {
      for (const page of live()) {
        const opened = openPopup(page, LISTED);
        if (opened) h.pages.push(opened);
      }
    },
    "Chrome shows the listed site from its own copy": () => moves(LISTED, false),
    "the person says yes for the task": () => {
      yes.add(`t1 ${SITE}`);
      return h.browsers.ownChromeChanged();
    },
    "the person says yes for another task": () => {
      yes.add(`t2 ${SITE}`);
      return h.browsers.ownChromeChanged();
    },
    "the person takes the yes back": () => {
      yes.clear();
      return h.browsers.ownChromeChanged();
    },
    "the person lists the page's own site": () => {
      sites.push("news.example");
      return h.browsers.ownChromeChanged();
    },
    "the person ends the task in Chrome": () => {
      for (const page of live()) page.inOwnChrome?.onStopped();
    },
    "Chrome closes": () => {
      gap = "closed";
      for (const page of live()) page.opened.onGone("lost");
    },
  };
  const settle = async () => {
    for (let turn = 0; turn < 12; turn += 1) await flush();
  };
  const check = (after: string) => {
    for (const page of live()) {
      const own = page.inOwnChrome;
      if (!own) continue;
      if (mayNot(own.group.task, page.current)) wrong.push(`${after}: stays at ${page.current}`);
      // Its sockets are held by the list its tab opened with, since no request tells of one.
      const missing = keptFrom(own.group.task).filter((site) => !own.keepsFrom.includes(site));
      if (missing.length > 0) wrong.push(`${after}: sockets may reach ${missing.join()}`);
    }
  };
  for (const step of order) {
    const done = Promise.resolve(steps[step]()).catch(() => undefined);
    if (settled) {
      await done;
      await settle();
      check(step);
    } else for (let turn = 0; turn < 30; turn += 1) await undefined;
  }
  await settle();
  await settle();
  check("the end");
  return { wrong, reached };
}

it.each([
  ["each settled", true],
  ["the next begun while the last still opens", false],
] as const)(
  "keeps a listed site out of the person's Chrome in every order of steps, %s",
  async (_how, settled) => {
    const failures: string[] = [];
    let own = 0;
    let listedWithYes = 0;
    const fromNothing = orders(STEPS);
    const fromAPage = fromNothing.map((order): Event[] => ["the task opens a page", ...order]);
    for (const order of [...fromNothing, ...fromAPage]) {
      const { wrong, reached } = await run(order, settled);
      if (wrong.length > 0) failures.push(`${order.join(" > ")}: ${wrong.join("; ")}`);
      if (reached.own) own += 1;
      if (reached.listedWithYes) listedWithYes += 1;
    }
    expect(failures.slice(0, 10)).toEqual([]);
    // The orders do reach the person's Chrome, and the listed site with a yes.
    expect(own).toBeGreaterThan(1_600);
    expect(listedWithYes).toBeGreaterThan(100);
  },
  60_000,
);

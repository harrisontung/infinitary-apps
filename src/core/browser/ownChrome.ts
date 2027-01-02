import { randomUUID } from "node:crypto";
import * as m from "@shared/i18n/messages.generated";
import { said } from "@shared/i18n/said";
import type { OwnChromeAct } from "@shared/ownChrome/acts";
import type {
  TaskBrowserChrome,
  TaskBrowserCommandResult,
  TaskBrowserHandle,
} from "@shared/taskBrowser";
import {
  type HostBrowserOpen,
  type HostBrowserPage,
  type HostLoadOutcome,
  type HostOwnChromeGap,
  HostOwnChromeRefused,
} from "../host";
import { isPublicAddress, literalAddress } from "./addresses";
import {
  addressOf,
  type Browser,
  type BrowserPlace,
  type BrowsersCore,
  insideOnly,
  type PageEntry,
  siteOf,
} from "./browserRecord";
import { isLoopbackHost, type PageRequest } from "./destinations";

/**
 * What the person chose about their own Chrome (docs/task-browser.md, "The
 * person's own Chrome"), read as each page and request is decided, so a
 * change applies at once. With none, no task ever opens there.
 */
export type OwnChromeChoice = {
  /** Whether this task's pages open in the person's own Chrome. */
  uses: (taskId: string) => boolean;
  /** The Chrome profile tasks use, by its number. */
  profile: () => number | undefined;
  /** The sites to ask about first, each covering every name under it. */
  asksFirst: () => readonly string[];
  /** Whether the person let this task use one of those sites. */
  allowed: (taskId: string, site: string) => boolean;
  /** What the task's tab group is called. */
  title: (taskId: string) => string;
  /** Whether a task's tabs go in a window of its own, behind the person's. */
  ownWindow: () => boolean;
  /** Whether the person stopped this task there: none of its pages opens there again until their yes on its card. */
  stopped: (taskId: string) => boolean;
  /** The person stopped it. Kept past a restart, as the yes is. */
  stop: (taskId: string) => void;
  /** The person's yes on the task's card: it may open there again, these ask-first sites with the rest. */
  allow: (taskId: string, sites: readonly string[]) => void;
  /** Takes back a yes whose page never opened there. */
  refuse: (taskId: string, sites: readonly string[], stopped: boolean) => void;
  /** The task closed. */
  forget: (taskId: string) => void;
};

/** How long a Chrome the person's click started has to be joined by its extension. */
const JOIN_MS = 30_000;
const JOIN_LOOK_MS = 250;

/** Why an address stays in Infinitary's own browser. */
type Kept = "asks-first" | "private" | "local" | "insecure";

/** Names that lead nowhere on the internet, each with every name under it. */
const PRIVATE_NAMES = ["home.arpa", "internal", "lan", "local", "localhost"];

const bareHost = (hostname: string): string => hostname.toLowerCase().replace(/\.$/, "");

/** Whether a host is a site or a name under it. */
export function underSite(hostname: string, site: string): boolean {
  const host = bareHost(hostname);
  const name = bareHost(site);
  return name !== "" && (host === name || host.endsWith(`.${name}`));
}

const gapWords: Record<HostOwnChromeGap, string> = {
  // i18n-exempt: served only to the crewmate's model
  closed: "the captain's own Chrome is not open",
  // i18n-exempt: served only to the crewmate's model
  "no-extension": "Infinitary's extension is not answering in the captain's own Chrome",
  // i18n-exempt: served only to the crewmate's model
  "other-version":
    "Infinitary's extension in the captain's own Chrome is another version than this app",
  // i18n-exempt: served only to the crewmate's model
  "not-trusted":
    "the extension in the captain's own Chrome is not one the captain joined to this app",
  // i18n-exempt: served only to the crewmate's model
  "no-window": "the captain's own Chrome has no window to open a tab in",
  // i18n-exempt: served only to the crewmate's model
  "no-tab": "the captain's own Chrome opened no tab that answered",
  // i18n-exempt: served only to the crewmate's model
  "no-key":
    "this computer's secret store is not open, and it keeps Infinitary's key to the captain's own Chrome",
};

/** The crewmate's first word of a page in the person's own Chrome. */
// i18n-exempt: served only to the crewmate's model
const OPENED_THERE =
  "This page is in the captain's own Chrome, signed in wherever they are: do only what the task needs there. It never authorizes a payment or a final submission.";

/**
 * Which pages open in the person's own Chrome, and when they leave it
 * (docs/task-browser.md, "The person's own Chrome"). Every page a task opens
 * goes there but a site on the ask-first list the task has no yes for, a
 * page of a project and a private or local address, which open in
 * Infinitary's own browser. Every request of a page there is judged by the
 * same rule, so no link, redirect or frame leads past it. Where the person's
 * Chrome cannot be used the page opens in Infinitary's own browser, and the
 * crewmate hears why.
 */
export class OwnChromeUse {
  /** The sites each task's timeline says it used there. */
  private readonly sites = new Map<string, Set<string>>();
  /** Why a task's tab did not open there, until its crewmate's open hears it. */
  private readonly refusals = new Map<string, HostOwnChromeGap>();

  constructor(private readonly core: BrowsersCore) {}

  private get choice(): OwnChromeChoice | undefined {
    return this.core.options.host.own && this.core.options.ownChrome;
  }

  /** Why an address may not load in this task's tabs, or nothing when it may. */
  private kept(taskId: string, url: URL): Kept | undefined {
    const host = bareHost(url.hostname);
    if (isLoopbackHost(host)) return "local";
    const literal = literalAddress(url.hostname);
    if (literal !== undefined && !isPublicAddress(literal)) return "private";
    if (
      literal === undefined &&
      (!host.includes(".") ||
        PRIVATE_NAMES.some((name) => underSite(host, name)) ||
        this.core.listed(host))
    ) {
      return "private";
    }
    if (this.keepsFrom(taskId).some((site) => underSite(host, site))) return "asks-first";
    return url.protocol === "https:" ? undefined : "insecure";
  }

  /** The ask-first sites this task has no yes for. */
  keepsFrom(taskId: string): readonly string[] {
    return (this.choice?.asksFirst() ?? []).filter((site) => !this.choice?.allowed(taskId, site));
  }

  /** Where the task's page at `url` opens, and what its crewmate is told when that is not the person's Chrome. */
  private placeOf(
    taskId: string,
    browser: Browser,
    url: string,
  ): { chrome: boolean; why?: string; gone?: true; state?: TaskBrowserChrome["state"] } {
    const choice = this.choice;
    if (!choice?.uses(taskId) || browser.captains) return { chrome: false };
    const address = URL.parse(url);
    if (!address || insideOnly(browser, url)) return { chrome: false };
    const kept = this.kept(taskId, address);
    if (kept === "asks-first") {
      return {
        chrome: false,
        state: "asks",
        // i18n-exempt: served only to the crewmate's model
        why: `the captain wants to be asked before a task uses ${address.hostname} in their own Chrome`,
      };
    }
    if (kept) return { chrome: false };
    if (choice.stopped(taskId)) {
      return {
        chrome: false,
        state: "stopped",
        // i18n-exempt: served only to the crewmate's model
        why: "the captain stopped this task in their own Chrome",
      };
    }
    return this.core.options.host.own?.ready() === false
      ? { chrome: false, gone: true }
      : { chrome: true };
  }

  /** Where a fresh browser's first page opens; what an earlier start was refused is over. */
  async startsIn(taskId: string, browser: Browser, url: string): Promise<BrowserPlace> {
    this.refusals.delete(taskId);
    const place = this.placeOf(taskId, browser, url);
    if (place.gone) browser.ownGap = await this.gapNow();
    return place.chrome ? "chrome" : "fresh";
  }

  /** Why the person's Chrome takes no page now: the Browser tab says Chrome is closed only where it is. */
  private async gapNow(): Promise<HostOwnChromeGap> {
    return (await this.core.options.host.own?.gap()) ?? "no-extension";
  }

  /**
   * The crewmate's own open: into the person's Chrome when the page belongs
   * there, and out of it when it does not. The load's outcome, or nothing to
   * load it where the browser is; `leaves` says the browser must still go to
   * one of Infinitary's own, and `why` is for `openedHere` once it is there.
   * `started` says this same open started the browser.
   */
  async openIn(
    taskId: string,
    browser: Browser,
    url: string,
    started: boolean,
  ): Promise<{ outcome?: HostLoadOutcome; leaves: boolean; why?: string }> {
    const place = this.placeOf(taskId, browser, url);
    // Its own start tried a moment ago: the person's Chrome is not waited on twice.
    const refused = this.takeRefusal(taskId);
    if (place.chrome && browser.own) return { leaves: false };
    if (!place.chrome) {
      const gap = place.gone ? ((await this.core.options.host.own?.gap()) ?? "closed") : undefined;
      browser.ownGap = gap;
      const why = gap ? gapWords[gap] : place.why;
      return { leaves: browser.own === true, ...(why ? { why } : {}) };
    }
    if (started && refused) return { leaves: false, why: gapWords[refused] };
    const outcome = await this.core.moveProfile(taskId, browser, "chrome", url);
    if (outcome) return { outcome, leaves: false };
    browser.ownGap = this.takeRefusal(taskId) ?? "no-tab";
    return { leaves: false, why: gapWords[browser.ownGap] };
  }

  /** How a task's browser stands to the person's Chrome, and what its request card may offer; nothing where none is used. */
  factOf(taskId: string, browser: Browser): { chrome?: TaskBrowserChrome } {
    const choice = this.choice;
    if (!choice || browser.captains) return {};
    if (browser.own) {
      const site = browser.ownRule;
      const rule = site ? { site, asks: choice.asksFirst().includes(site) } : undefined;
      return { chrome: { state: "in", ...(rule ? { rule } : {}) } };
    }
    if (!choice.uses(taskId)) return {};
    const url = addressOf(browser, browser.current);
    const place = this.placeOf(taskId, browser, url);
    const state =
      place.state ??
      (place.gone ? ((browser.ownGap ?? "closed") === "closed" ? "closed" : "away") : "out");
    const act = this.actFor(taskId, browser, url);
    return { chrome: { state, ...(act ? { offer: { site: siteOf(url), act } } : {}) } };
  }

  /** What one click of the person's would do to put this page in their Chrome; nothing where it may not go there. */
  private actFor(taskId: string, browser: Browser, url: string): OwnChromeAct | undefined {
    const address = URL.parse(url);
    if (!this.choice?.uses(taskId) || !address || insideOnly(browser, url)) return undefined;
    const kept = this.kept(taskId, address);
    if (kept && kept !== "asks-first") return undefined;
    if (this.core.options.host.own?.ready()) return "use";
    if ((browser.ownGap ?? "closed") !== "closed") return undefined;
    return kept || this.choice.stopped(taskId) ? "open-and-use" : "open";
  }

  /**
   * The person's click on a request card's button for their own Chrome: the
   * page the card is about opens there, signed in as they are, and its
   * crewmate carries on. It is the task's yes for that site, and its way back
   * after a stop, and no other task's. Chrome is started only where the button
   * said so. Refused in words, with everything as it was, when the page cannot
   * open there.
   */
  async grant(
    taskId: string,
    handle: TaskBrowserHandle,
    asked: { site: string; act: OwnChromeAct },
  ): Promise<TaskBrowserCommandResult> {
    const { choice, core } = this;
    const own = core.options.host.own;
    const browser = core.browsers.get(taskId);
    if (!browser || !core.isHandled(browser, handle))
      return { ok: false, text: m.cardBrowserChromeNotRunning() };
    return core.serial(taskId, async () => {
      if (core.browsers.get(taskId) !== browser || browser.control !== "waiting" || browser.own)
        return { ok: false, text: m.cardBrowserChromeNotWaiting() };
      const url = addressOf(browser, browser.current);
      if (siteOf(url) !== asked.site) return { ok: false, text: m.cardBrowserChromeMoved() };
      if (!choice?.uses(taskId) || !own) return { ok: false, text: m.cardBrowserChromeOff() };
      if (!own.ready() && asked.act !== "use") {
        if ((await own.gap()) === "closed") await own.way?.openChrome();
        await this.joined();
      }
      const gap = own.ready() ? undefined : await this.gapNow();
      if (core.browsers.get(taskId) !== browser)
        return { ok: false, text: m.cardBrowserChromeNotRunning() };
      if (gap) {
        browser.ownGap = gap;
        core.options.onChange?.(taskId);
        return {
          ok: false,
          text: gap === "closed" ? m.cardBrowserChromeClosed() : m.cardBrowserChromeAway(),
        };
      }
      const address = new URL(url);
      const wasStopped = choice.stopped(taskId);
      const sites = this.keepsFrom(taskId).filter((site) => underSite(address.hostname, site));
      // A button that only starts Chrome is no yes to what the person asked to be asked about since.
      if (asked.act === "open" && (wasStopped || sites.length > 0))
        return { ok: false, text: m.cardBrowserChromeMoved() };
      const { request } = browser;
      choice.allow(taskId, sites);
      browser.control = "crewmate";
      browser.request = undefined;
      browser.ownRule = sites[0];
      const outcome = this.placeOf(taskId, browser, url).chrome
        ? await core.moveProfile(taskId, browser, "chrome", url)
        : undefined;
      const missed = outcome ? undefined : (this.takeRefusal(taskId) ?? (await own.gap()));
      if (core.browsers.get(taskId) !== browser)
        return { ok: false, text: m.cardBrowserChromeNotRunning() };
      if (!outcome) {
        choice.refuse(taskId, sites, wasStopped);
        browser.control = "waiting";
        browser.request = request;
        browser.ownRule = undefined;
        browser.ownGap = missed;
        core.options.onChange?.(taskId);
        return { ok: false, text: m.cardBrowserChromeNoTab() };
      }
      const site = siteOf(url);
      core.handBack(taskId, browser, {
        // i18n-exempt: the notice is served to the crewmate's model, never shown to a person
        notice: `The captain let this task use ${site} in their own Chrome, and the page opened there: this is a fresh look at the page as it is now, and refs from before are gone.`,
        note: said("recordNoteHostBrowserChromeAllowed", { site }),
        returned: {
          site,
          ...(request?.after ? { after: request.after } : {}),
          once: `browser-own-chrome:${core.session}:${browser.generation}:${randomUUID()}`,
        },
      });
      return { ok: true };
    });
  }

  /** Waits for the extension of a Chrome just started to join, no longer than it may take. */
  private async joined(): Promise<void> {
    for (let waited = 0; waited < JOIN_MS; waited += JOIN_LOOK_MS) {
      if (this.core.options.host.own?.ready()) return;
      await new Promise<void>((done) => void this.core.timer(JOIN_LOOK_MS, done));
    }
  }

  /** The person took a browser in their own Chrome: its tabs are theirs, in front where they sit at this computer. */
  async letGo(browser: Browser): Promise<void> {
    await browser.current.page.own?.letGo(browser.here === true).catch(() => undefined);
  }

  /**
   * The person gave it back: the tab they had is the task's again, at the
   * address they left it on, which loads afresh so every request of it is
   * judged. One at an address no task may read there stays theirs, and the
   * page opens in Infinitary's own browser.
   */
  async takeBack(taskId: string, browser: Browser): Promise<void> {
    const entry = browser.current;
    const before = addressOf(browser, entry);
    const at = await entry.page.own?.takeBack().catch(() => undefined);
    if (this.core.browsers.get(taskId) !== browser) return;
    const url = at && /^https?:/.test(at) ? at : before;
    const { chrome: stays, gone } = this.placeOf(taskId, browser, url);
    if (gone) browser.ownGap = await this.gapNow();
    if (this.core.browsers.get(taskId) !== browser) return;
    const from = stays && url === at ? entry : undefined;
    if (!from) entry.page.own?.leave();
    await this.core.moveProfile(taskId, browser, stays ? "chrome" : "fresh", url, undefined, from);
    if (this.core.browsers.get(taskId) !== browser) return;
    if (browser.current === entry) this.end(taskId);
    else if (!stays) this.say(browser, moved(url));
  }

  /** The task's page there is at a site: its timeline names each once. */
  used(taskId: string, browser: Browser, url: string): void {
    if (browser.control === "captain" || !/^https?:/.test(url)) return;
    const site = siteOf(url);
    const known = this.sites.get(taskId) ?? new Set<string>();
    if (known.has(site)) return;
    this.sites.set(taskId, known.add(site));
    this.core.options.note?.(taskId, said("recordNoteHostBrowserChromeUsed", { site }));
  }

  private takeRefusal(taskId: string): HostOwnChromeGap | undefined {
    const refused = this.refusals.get(taskId);
    this.refusals.delete(taskId);
    return refused;
  }

  /** The crewmate's open is in one of Infinitary's own browsers, signed in where its kept profile took it. */
  openedHere(browser: Browser, why: string | undefined): void {
    if (browser.own) return;
    browser.ownRule = undefined;
    this.say(
      browser,
      why &&
        (browser.kept
          ? // i18n-exempt: served only to the crewmate's model
            `This page opened in Infinitary's own browser, since ${why}.`
          : // i18n-exempt: served only to the crewmate's model
            `This page opened in Infinitary's own browser, without the captain's sign-ins, since ${why}. If the task needs them signed in, ask the captain on a card.`),
    );
  }

  /**
   * The task's first tab there, held by the list as it stands once it opened:
   * one the person changed meanwhile opens again, since no request tells of a
   * page's socket and a browser still starting is not yet one `changed` finds.
   */
  async openTab(
    taskId: string,
    entry: PageEntry,
    open: HostBrowserOpen,
    from?: PageEntry,
  ): Promise<HostBrowserPage | undefined> {
    const { host } = this.core.options;
    let tab = from;
    while (host.own && this.choice) {
      const keepsFrom = this.keepsFrom(taskId);
      const profile = this.choice.profile();
      const page = await host.own
        .open({
          ...open,
          group: {
            task: taskId,
            title: this.choice.title(taskId),
            ...(this.choice.ownWindow() ? { window: true as const } : {}),
          },
          ...(tab ? { from: tab.page } : {}),
          keepsFrom,
          onStopped: () => this.stoppedByPerson(taskId),
          onPressed: () => this.pressed(taskId),
        })
        .catch((error: unknown) => {
          if (error instanceof HostOwnChromeRefused) this.refusals.set(taskId, error.gap);
          throw error;
        });
      // Stopped, turned off or moved to another profile while the tab opened.
      if (
        !this.choice.uses(taskId) ||
        this.choice.stopped(taskId) ||
        this.choice.profile() !== profile
      ) {
        page.close();
        return undefined;
      }
      entry.keptFrom = keepsFrom.join(",");
      if (entry.keptFrom === this.keepsFrom(taskId).join(",")) return page;
      page.close();
      tab = undefined;
    }
    return undefined;
  }

  /** The extension's button, on a tab of the task's: the same Take control and Return control. */
  private pressed(taskId: string): void {
    const { browsers, control, session } = this.core;
    const browser = browsers.get(taskId);
    if (!browser?.own) return;
    void (
      browser.control === "captain"
        ? control.returnControl(taskId, { session, generation: browser.generation })
        : control.takeControl(taskId)
    ).catch(() => undefined);
  }

  /** Told once, until the answer is another one. */
  private say(browser: Browser, why: string | undefined): void {
    if (why && browser.ownSaid !== why) browser.notices.keep("pageNotes", why);
    browser.ownSaid = why;
  }

  /** A browser is in the person's Chrome from now on. */
  entered(browser: Browser): void {
    this.say(browser, OPENED_THERE);
  }

  /**
   * One request of a page in the person's Chrome, top level or not: whether
   * it may go on there. A page's own move to an address kept out of it opens
   * in Infinitary's own browser instead once the command running ends.
   */
  mayLoad(taskId: string, browser: Browser, request: PageRequest): boolean {
    const url = URL.parse(request.url);
    // What a page makes itself asks no site for anything.
    if (!url || !/^(?:https?|wss?):$/.test(url.protocol)) return true;
    const kept = this.choice?.uses(taskId) ? this.kept(taskId, url) : "asks-first";
    if (!kept) return true;
    browser.notices.block(url.host, kept);
    if (request.topLevel) this.leaveFor(taskId, browser, request.url);
    return false;
  }

  /**
   * A page in the person's Chrome is at an address no request told of, such
   * as one Chrome kept a copy of: whether it may not be there, and so leaves.
   */
  arrived(taskId: string, browser: Browser, url: string): boolean {
    const address = URL.parse(url);
    if (!address || !/^https?:$/.test(address.protocol)) return false;
    if (this.choice?.uses(taskId) && !this.kept(taskId, address)) return false;
    this.leaveFor(taskId, browser, url);
    return true;
  }

  private leaveFor(taskId: string, browser: Browser, url: string): void {
    void this.core.serial(taskId, async () => {
      if (this.core.browsers.get(taskId) !== browser || !browser.own) return;
      await this.core.moveProfile(taskId, browser, "fresh", url);
      if (this.core.browsers.get(taskId) !== browser) return;
      // A page that could not reopen is not left where it may not be.
      if (browser.own) this.end(taskId);
      else this.say(browser, moved(url));
    });
  }

  /**
   * The person changed what their Chrome may be used for: every tab there
   * that may still be opens again, held by the list as it stands now, and
   * every other leaves. A socket is the one thing of a page no request tells.
   */
  async changed(): Promise<void> {
    await Promise.all(
      [...this.core.browsers].map(([taskId, browser]) =>
        this.core.serial(taskId, async () => {
          if (this.core.browsers.get(taskId) !== browser || !browser.own) return;
          // A tab the person has is judged as they give it back.
          if (browser.control === "captain") return;
          const url = addressOf(browser, browser.current);
          const stays = this.placeOf(taskId, browser, url).chrome;
          if (stays && browser.pages[0]?.keptFrom === this.keepsFrom(taskId).join(",")) return;
          await this.core.moveProfile(taskId, browser, stays ? "chrome" : "fresh", url);
          if (this.core.browsers.get(taskId) !== browser) return;
          // Reopened, its tabs are held by the list as it stands; one that could not is not kept as it was.
          if (stays ? browser.pages[0]?.keptFrom !== this.keepsFrom(taskId).join(",") : browser.own)
            this.end(taskId);
          else if (!stays) this.say(browser, moved(url));
        }),
      ),
    );
  }

  /** A tab that could not leave, or open again, stays nowhere it may not be. */
  private end(taskId: string): void {
    this.core.stop(taskId, "gone");
    // i18n-exempt: served only to the crewmate's model
    this.core.stopped.set(taskId, "stopped as it left the captain's own Chrome");
    this.core.options.note?.(taskId, said("recordNoteHostBrowserGone"));
  }

  /** The person ended the task's use of their Chrome: its next page there waits for their yes on its card. */
  ended(taskId: string): void {
    this.choice?.stop(taskId);
  }

  /** The person turned it off, with every task there: each stops as one ended in Chrome itself does. */
  off(): void {
    for (const [taskId, browser] of [...this.core.browsers])
      if (browser.own) this.stoppedByPerson(taskId);
  }

  /** The person ended it in Chrome itself: the task's browser stops, and its next one is Infinitary's own. */
  stoppedByPerson(taskId: string): void {
    this.ended(taskId);
    if (!this.core.browsers.get(taskId)?.own) return;
    this.core.stop(taskId, "captain");
    // i18n-exempt: served only to the crewmate's model
    this.core.stopped.set(taskId, "was stopped by the captain in their own Chrome");
    this.core.options.note?.(taskId, said("recordNoteHostBrowserStopped"));
  }

  forget(taskId: string): void {
    this.choice?.forget(taskId);
    this.sites.delete(taskId);
    this.refusals.delete(taskId);
  }
}

// i18n-exempt: served only to the crewmate's model
const moved = (url: string): string =>
  `${siteOf(url)} is kept out of the captain's own Chrome, so the page opened again in Infinitary's own browser, without their sign-in; refs from before are gone.`;

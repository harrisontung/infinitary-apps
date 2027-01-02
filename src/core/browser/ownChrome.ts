import { said } from "@shared/i18n/said";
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
  /** The sites to ask about first, each covering every name under it. */
  asksFirst: () => readonly string[];
  /** Whether the person let this task use one of those sites. */
  allowed: (taskId: string, site: string) => boolean;
  /** What the task's tab group is called. */
  title: (taskId: string) => string;
};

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
  /** The tasks the person stopped in Chrome itself: none opens there again in this run. */
  private readonly ended = new Set<string>();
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
  ): { chrome: boolean; why?: string; gone?: true } {
    const choice = this.choice;
    if (!choice?.uses(taskId) || browser.captains) return { chrome: false };
    const address = URL.parse(url);
    if (!address || insideOnly(browser, url)) return { chrome: false };
    const kept = this.kept(taskId, address);
    if (kept === "asks-first") {
      return {
        chrome: false,
        // i18n-exempt: served only to the crewmate's model
        why: `the captain wants to be asked before a task uses ${address.hostname} in their own Chrome`,
      };
    }
    if (kept) return { chrome: false };
    if (this.ended.has(taskId)) {
      // i18n-exempt: served only to the crewmate's model
      return {
        chrome: false,
        why: "the captain stopped this task in their own Chrome",
      };
    }
    return this.core.options.host.own?.ready() === false
      ? { chrome: false, gone: true }
      : { chrome: true };
  }

  /** Where a fresh browser's first page opens; what an earlier start was refused is over. */
  startsIn(taskId: string, browser: Browser, url: string): BrowserPlace {
    this.refusals.delete(taskId);
    return this.placeOf(taskId, browser, url).chrome ? "chrome" : "fresh";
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
      const why = place.gone
        ? gapWords[(await this.core.options.host.own?.gap()) ?? "closed"]
        : place.why;
      return { leaves: browser.own === true, ...(why ? { why } : {}) };
    }
    if (started && refused) return { leaves: false, why: gapWords[refused] };
    const outcome = await this.core.moveProfile(taskId, browser, "chrome", url);
    if (outcome) return { outcome, leaves: false };
    return { leaves: false, why: gapWords[this.takeRefusal(taskId) ?? "no-tab"] };
  }

  private takeRefusal(taskId: string): HostOwnChromeGap | undefined {
    const refused = this.refusals.get(taskId);
    this.refusals.delete(taskId);
    return refused;
  }

  /** The crewmate's open is in one of Infinitary's own browsers, signed in where its kept profile took it. */
  openedHere(browser: Browser, why: string | undefined): void {
    if (browser.own) return;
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
  ): Promise<HostBrowserPage | undefined> {
    const { host } = this.core.options;
    while (host.own && this.choice) {
      const keepsFrom = this.keepsFrom(taskId);
      const page = await host.own
        .open({
          ...open,
          group: { task: taskId, title: this.choice.title(taskId) },
          keepsFrom,
          onStopped: () => this.stoppedByPerson(taskId),
        })
        .catch((error: unknown) => {
          if (error instanceof HostOwnChromeRefused) this.refusals.set(taskId, error.gap);
          throw error;
        });
      entry.keptFrom = keepsFrom.join(",");
      if (entry.keptFrom === this.keepsFrom(taskId).join(",")) return page;
      page.close();
    }
    return undefined;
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

  /** The person ended it in Chrome itself: the task's browser stops, and its next one is Infinitary's own. */
  stoppedByPerson(taskId: string): void {
    this.ended.add(taskId);
    if (!this.core.browsers.has(taskId)) return;
    this.core.stop(taskId, "captain");
    // i18n-exempt: served only to the crewmate's model
    this.core.stopped.set(taskId, "was stopped by the captain in their own Chrome");
    this.core.options.note?.(taskId, said("recordNoteHostBrowserStopped"));
  }

  forget(taskId: string): void {
    this.ended.delete(taskId);
    this.refusals.delete(taskId);
  }
}

// i18n-exempt: served only to the crewmate's model
const moved = (url: string): string =>
  `${siteOf(url)} is kept out of the captain's own Chrome, so the page opened again in Infinitary's own browser, without their sign-in; refs from before are gone.`;

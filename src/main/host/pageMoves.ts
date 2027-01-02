import type { WebContents } from "electron";

/** An address a site answers. */
export const WEB_NAVIGATION = /^https?:/i;

/** Why the page's loads go past its sites' service workers for now. */
type PastWorkers = "unguarded" | "refused";

/** Asks the core's policy about a page's own address. */
type JudgePage = (url: string) => boolean;

const moves = new WeakMap<WebContents, PageMoves>();

/** An address without its fragment, which a load's start and its request need not name alike. */
function pageOf(url: string): string {
  const at = url.indexOf("#");
  return at < 0 ? url : url.slice(0, at);
}

/**
 * Where a built-in engine page's own loads go (docs/task-browser.md, "The
 * page's own loads"). The policy is asked about each address as the load turns to
 * it, once: as the load starts and at every redirect. The load's request then
 * gets that answer from its session's request hook (`answerFor`), which alone
 * ends a refused load, so the page shows the engine's own error at the
 * refused address.
 */
export class PageMoves {
  /** The address the page's load is at, and the policy's answer. */
  private at: { url: string; allowed: boolean } | undefined;
  /** An address whose load starts over, so its answer stands. */
  private again: PageMoves["at"];
  private readonly past = new Set<PastWorkers>();
  private leaving = false;

  constructor(
    private readonly contents: WebContents,
    private readonly judge: JudgePage,
  ) {
    moves.set(contents, this);
    contents.on("did-start-navigation", (event) => {
      if (!event.isMainFrame || event.isSameDocument) return;
      this.leaving = false;
      const again = this.again;
      this.again = undefined;
      if (!WEB_NAVIGATION.test(event.url)) this.at = undefined;
      else if (again?.url === pageOf(event.url)) this.at = again;
      else this.turnTo(event.url);
      // The engine reads this for the load once its listeners have run, and
      // never again for that load.
      this.pastWorkers("refused", this.at?.allowed === false);
    });
    contents.on("will-redirect", (event) => {
      if (!event.isMainFrame || !WEB_NAVIGATION.test(event.url)) return;
      if (this.turnTo(event.url)) return;
      // The load began with its sites' workers, so it is ended here and one of
      // the host's own takes the page to the address past them.
      event.preventDefault();
      this.again = this.at;
      this.leaving = true;
      const { url } = event;
      // Electron is still inside the load it ends here.
      setImmediate(() => {
        if (contents.isDestroyed() || !this.leaving) return;
        contents.loadURL(url).catch(() => undefined);
      });
    });
  }

  static of(contents: WebContents): PageMoves | undefined {
    return moves.get(contents);
  }

  /** The policy's answer for a document's request, or nothing when the load never turned to that address. */
  answerFor(url: string): boolean | undefined {
    return this.at?.url === pageOf(url) ? this.at.allowed : undefined;
  }

  /** Whether a refused redirect ended the page's load and the one that shows it has not begun. */
  get betweenLoads(): boolean {
    return this.leaving;
  }

  /** The same load over from its start, at the address it is at. */
  startOver(): void {
    this.again = this.at;
    this.contents.reload();
  }

  /** Takes the page's loads past service workers while any reason holds; the engine needs its network domain on first. */
  pastWorkers(why: PastWorkers, on: boolean): void {
    const before = this.past.size > 0;
    if (on) this.past.add(why);
    else this.past.delete(why);
    const bypass = this.past.size > 0;
    if (bypass === before) return;
    void this.contents.debugger
      .sendCommand("Network.setBypassServiceWorker", { bypass })
      .catch(() => undefined);
  }

  private turnTo(url: string): boolean {
    const allowed = this.judge(url);
    this.at = { url: pageOf(url), allowed };
    return allowed;
  }
}

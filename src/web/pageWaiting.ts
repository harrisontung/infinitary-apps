import { FILES_WAITING, type WaitingPage } from "@shared/filesWaiting";

/**
 * What waits in this page's reply fields, said to the first mate on the
 * page's own connection (docs/card-authoring.md, "Files that wait
 * elsewhere"), as a computer's program says it for its windows: at each
 * change and at each welcome, an empty list included. A page that closes or
 * loads again takes its files with it and says so as it goes; one the
 * browser only set aside says them again as it comes back.
 */
export class PageWaiting {
  private page: WaitingPage | null = null;

  constructor(
    private readonly send: (pages: WaitingPage[]) => Promise<unknown>,
    private readonly homeChanges: () => readonly string[] | undefined,
  ) {
    window.addEventListener("pagehide", () => {
      if (this.page) this.tell([]);
    });
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) this.connected();
    });
  }

  say(page: WaitingPage): void {
    this.page = page.cards.length > 0 ? page : null;
    this.connected();
  }

  /** A new connection knows nothing the last one was told. */
  connected(): void {
    this.tell(this.page ? [this.page] : []);
  }

  private tell(pages: WaitingPage[]): void {
    if (!this.homeChanges()?.includes(FILES_WAITING)) return;
    // Out of reach: said again at the next welcome.
    this.send(pages).catch(() => {});
  }
}

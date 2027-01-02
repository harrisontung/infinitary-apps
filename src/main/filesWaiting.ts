import type { WaitingPage } from "@shared/filesWaiting";
import type { WebContents } from "electron";
import { onPageLeft } from "./pageLeft";

/**
 * What waits in the cards' reply fields of this program's pages, the card
 * overlay's among them (docs/card-authoring.md, "Files that wait elsewhere"):
 * each page says its own counts, and the shell says them all, as one list,
 * to the first mate the windows show. A page's files go with it, so one that
 * closes, reloads or dies leaves the list.
 */
export class FilesWaitingHere {
  private readonly pages = new Map<WebContents, WaitingPage>();
  private readonly followed = new WeakSet<WebContents>();

  /** `tell` hears every list, one that says again what the last did included. */
  constructor(private readonly tell: () => void) {}

  say(sender: WebContents, page: WaitingPage): void {
    if (!this.followed.has(sender)) {
      this.followed.add(sender);
      const left = () => this.left(sender);
      sender.once("destroyed", left);
      sender.on("render-process-gone", left);
      sender.on("did-start-navigation", (details) => {
        if (details.isMainFrame && !details.isSameDocument) left();
      });
      onPageLeft(sender, left);
    }
    if (page.cards.length === 0) {
      this.left(sender);
      return;
    }
    this.pages.set(sender, page);
    this.tell();
  }

  all(): WaitingPage[] {
    return [...this.pages.values()];
  }

  private left(sender: WebContents): void {
    if (this.pages.delete(sender)) this.tell();
  }
}

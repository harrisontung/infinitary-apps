import { WEB_NAVIGATION } from "../pageMoves";
import { pageDrawn } from "../pageProtocol";
import type { ProtocolSend } from "../wheelScroll";

/** How long a command waits for the page to be past a refused document. */
const PAST_MS = 10_000;

/** What a held page still tells the host: its loads, and the frames and workers Chrome holds for it. */
const TOLD_WHILE_HELD = new Set([
  "Target.attachedToTarget",
  "Target.detachedFromTarget",
  "Page.frameNavigated",
  "Page.frameStartedLoading",
  "Page.frameStoppedLoading",
  "Page.javascriptDialogClosed",
  "Runtime.executionContextDestroyed",
  "Runtime.executionContextsCleared",
  "Security.certificateError",
  "Inspector.targetCrashed",
]);

/** A refused document the page is on its way past. */
type Left = { load: string; url: string; replaced: boolean };

/**
 * The documents of a Chrome page's top frame, each put to the core's policy
 * once (docs/task-browser.md, "The page's own loads"): as Chrome pauses a
 * document's request, or as it tells of the document's answer, which comes
 * ahead of everything the document does. For a refused answer the host takes
 * the page on to Chrome's error at that address, and holds the page until the
 * error is drawn: until then nothing it answers or tells is given on.
 */
export class TopDocuments {
  /** The address the top frame's load was last judged at. */
  private judged: { load: string; url: string } | undefined;
  private left: Left | undefined;
  private readonly waiting = new Set<() => void>();
  private refusals = 0;
  /** The origin of the last refused answer, until the policy allows an address there. */
  private refused: string | undefined;

  constructor(
    private readonly top: string,
    private readonly judge: (url: string) => boolean,
    /** Chrome's own protocol, past the hold. */
    private readonly send: ProtocolSend,
    /** The page is past a refused document and answers again. */
    private readonly freed: () => void,
  ) {}

  /** The policy's answer for a document's request Chrome paused. */
  request(load: string, url: string): boolean {
    this.judged = { load, url };
    const { left } = this;
    // What the host left is refused without asking the policy twice.
    if (left && (left.load === load || left.url === url)) return false;
    const allowed = this.judge(url);
    // A held page's requests for its own files come here too.
    if (allowed && !left && this.refused === URL.parse(url)?.origin) this.refused = undefined;
    return allowed;
  }

  /** An event of the page's own session. */
  onEvent(method: string, params: Record<string, unknown>): void {
    if (params.type !== "Document" || params.frameId !== this.top) return;
    const load = String(params.requestId);
    if (method === "Network.responseReceived") {
      this.answered(load, String((params.response as { url?: string }).url));
    } else if (method === "Network.requestWillBeSent") {
      // Chrome's own redirects, such as to https, name an address nobody asked for.
      const hop = params.redirectResponse as
        | { url?: string; fromServiceWorker?: boolean }
        | undefined;
      if (hop?.fromServiceWorker) this.answered(load, String(hop.url));
    }
  }

  /** Chrome has an answer for a document's address. */
  private answered(load: string, url: string): void {
    if (!WEB_NAVIGATION.test(url) || this.left?.load === load) return;
    if (this.judged?.load === load && this.judged.url === url) return;
    if (this.request(load, url)) return;
    this.refusals += 1;
    this.refused = new URL(url).origin;
    this.left = { load, url, replaced: false };
    void this.send("Network.setBypassServiceWorker", { bypass: true }).catch(() => undefined);
    void this.send("Page.navigate", { url }).catch(() => undefined);
  }

  /**
   * The top frame shows a load's document, or Chrome's error for it
   * (`failed`). Answers whether it is the host's to tell of. A refused
   * document may have moved on itself, to one written in it, so only one the
   * policy was asked about since ends the hold.
   */
  shows(load: string, url: string, failed: boolean): boolean {
    // One Chrome had ready, kept whole for going back or made ahead of a
    // press, came with no load to ask about.
    if (!failed && this.judged?.load !== load) this.answered(load, url);
    const { left } = this;
    if (!left) return true;
    if (left.load === load || !(failed || this.judged?.load === load)) return false;
    left.replaced = true;
    void this.send("Network.setBypassServiceWorker", { bypass: false }).catch(() => undefined);
    // Chrome keeps the last document's picture up until the next one draws.
    void pageDrawn(this.send).then(() => {
      if (this.left !== left) return;
      this.free();
      this.freed();
    });
    return true;
  }

  /** Whether the page tells and answers nothing for now. */
  get held(): boolean {
    return this.left !== undefined;
  }

  /** Whether Chrome may still be at the refused document. */
  get atRefused(): boolean {
    return this.left?.replaced === false;
  }

  /**
   * Whether a file the page offers is the task's. A refused document that is
   * slow to leave can still offer one of its own site's after the hold, even
   * once the page has moved on again, and Chrome names the page alone.
   */
  givesFile(url: string): boolean {
    return !this.held && (!this.refused || URL.parse(url)?.origin !== this.refused);
  }

  /** Whether a held page's event is one the host still takes. */
  tells(method: string): boolean {
    return !this.held || TOLD_WHILE_HELD.has(method);
  }

  /** Resolves once the page is not held, and fails when that takes too long. */
  async ready(): Promise<void> {
    if (!this.held) return;
    await new Promise<void>((resolve, reject) => {
      const free = (): void => {
        clearTimeout(late);
        resolve();
      };
      const late = setTimeout(() => {
        this.waiting.delete(free);
        reject(new Error("the page is at a refused address"));
      }, PAST_MS);
      this.waiting.add(free);
    });
  }

  /**
   * Runs a command on the page once it is not held. One the page was held
   * during fails as a command its page left does, except an input, whose
   * answer holds nothing of the page's.
   */
  async command<T>(method: string, run: () => Promise<T>): Promise<T> {
    if (this.held) await this.ready();
    const { refusals } = this;
    const answer = await run();
    // i18n-exempt: the domain of Chrome's protocol, never shown
    if (refusals !== this.refusals && !method.startsWith("Input.")) {
      throw new Error("the page moved on");
    }
    return answer;
  }

  /** The page is gone, so nothing waits for it. */
  close(): void {
    this.free();
  }

  private free(): void {
    this.left = undefined;
    for (const free of this.waiting) free();
    this.waiting.clear();
  }
}

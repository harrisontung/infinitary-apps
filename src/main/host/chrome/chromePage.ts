import { makerDecides, opensAnotherApp } from "@core/browser/destinations";
import {
  CLIENT_CERTIFICATE_REFUSED,
  FORM_RESEND,
  type HostBrowserCookies,
  type HostBrowserOpen,
  type HostBrowserPage,
  type HostBrowserProxy,
  type HostBrowserViewport,
  type HostDownloadOffer,
  type HostLoadOutcome,
  type HostPageEvents,
} from "@core/host";
import { ANSWER_SEALED, FILE_BYTES, TOO_LARGE } from "@shared/ownChrome/wire";
import { namedScript, withScriptText } from "../namedScripts";
import {
  type AskGrants,
  endAsks,
  layOut,
  type OwnClipboard,
  type PageClipboard,
  type ProtocolPage,
  pageDrawn,
  pageSend,
  pageStorage,
  prepareProtocolPage,
  protocolCommands,
  protocolMessage,
  protocolState,
  restream,
  screencast,
  streamCapture,
  withinCapture,
} from "../pageProtocol";
import { besideStill, stillDone } from "../pageStill";
import type { SessionSend } from "../taskBrowserFrames";
import {
  answerWhole,
  fileNameOf,
  type Header,
  headerOf,
  isAttachment,
  RETURN_POLICY,
  shownAs,
  typeOf,
} from "./answerWhole";
import type { CdpPipe } from "./cdpPipe";
import { PageFrameIds } from "./pageFrameIds";
import { RequestMakers } from "./requestMakers";
import { TopDocuments } from "./topDocuments";

/**
 * One task page in Google Chrome (docs/task-browser.md, "Installed browser engines"): a tab of the task's own empty Chrome context, driven over
 * Chrome's protocol through the page's flattened session. What every engine
 * does the same comes from `../pageProtocol.ts`; this file re-makes over the
 * protocol what the built-in engine gets from Electron: the core's `allow`
 * on every request, the guard's sign-in, refusals, navigation and loads.
 */

/** How long a load the page started on its own is waited for. */
const SETTLE_MS = 10_000;
/**
 * How long after Chrome starts a move to another app the page goes to a
 * blank page and back: Chrome asks the computer which app claims the
 * address before it shows its question, and a page that went away before
 * the question came would still get it (INF-10590's lab waited this long).
 */
const RECOVER_AFTER_MS = 800;
/** How long after a page says it sends a form to a new window that window may be asked for. */
const POSTED_MS = 1_000;

/**
 * Chrome on Windows leaves a fresh page's first screenshot unanswered and
 * then every other one (#540), so there pictures come from the page's
 * picture stream. A Mac's Chrome answers every screenshot, and so does one
 * with no window on Linux, which shares Windows' path.
 */
export function pictureFromStream(platform: NodeJS.Platform): boolean {
  return platform === "linux" || platform === "win32";
}

/** Why a picture of a page in the person's own Chrome, which has windows, may never come. */
const DREW_NOTHING = // i18n-exempt: served only to the crewmate's model
  "the captain's own Chrome drew nothing, as while their computer's display is asleep; its words still read";

/** What Chrome calls a request the app ends. */
const ABORTED = "Aborted"; // i18n-exempt: Chrome's protocol value, never shown

/** Whether Chrome's log says only that a page in the person's own Chrome opens no window by itself. */
function sealWord(params: Record<string, unknown>): boolean {
  const { text } = (params.entry ?? {}) as { text?: string };
  // i18n-exempt: Chrome's own log words, matched and never shown
  return text?.startsWith("Blocked opening '") === true && text.includes("allow-popups");
}

/**
 * Whether an answer is a page shown in the browser, whose markup can hold
 * frames. Only such a page is answered whole under the return's policy:
 * reading a download's or a picture's body whole would hold it in memory
 * for nothing.
 */
function holdsFrames(headers: { name: string; value: string }[]): boolean {
  return ["text/html", "application/xhtml+xml"].includes(typeOf(headers)) && !isAttachment(headers);
}

/** Chrome's own name for a failed load, as the built-in engine names it (`ERR_...`). */
export function loadCode(errorText: string): string {
  return errorText.replace(/^net::/, "");
}

/** A redirect's `Location` as the address it leads to, read against the request it answers. */
function resolved(location: string, base: string): string {
  try {
    return new URL(location, base).href;
  } catch {
    return location;
  }
}

/**
 * A paused request's headers as `Fetch.continueRequest` takes them, with the
 * organization's added (`HostBrowserOpen.headers`), each replacing one of the
 * same name in any case. Chrome attaches cookies after this stage, so they
 * are never among the headers replaced. `Referer` is left for Chrome to
 * send: one named here goes on whole when the request is redirected to
 * another site, past the page's referrer policy.
 */
export function withHeaders(
  sent: Record<string, string>,
  added: readonly { name: string; value: string }[],
): { name: string; value: string }[] {
  const names = new Set(["referer", ...added.map((header) => header.name.toLowerCase())]);
  return [
    ...Object.entries(sent)
      .filter(([name]) => !names.has(name.toLowerCase()))
      .map(([name, value]) => ({ name, value })),
    ...added,
  ];
}

/** Whether a secure address leads to a host and port as a `CONNECT` names them. */
function leadsTo(address: string, asker: { host: string; port: number }): boolean {
  const url = URL.parse(address);
  return (
    url?.protocol === "https:" &&
    url.hostname.replace(/^\[(.*)\]$/, "$1") === asker.host &&
    Number(url.port || 443) === asker.port
  );
}

function outcomeOf(wait: LoadWait): HostLoadOutcome {
  const code = wait.certificate ?? wait.failed;
  return code ? { ok: false, code } : { ok: true };
}

const challengeOf = (params: Record<string, unknown>): { source?: string; origin?: string } =>
  params.authChallenge as { source?: string; origin?: string };

/**
 * Chrome's answer to a sign-in challenge (`Fetch.authRequired`): the guard's
 * own sign-in for the guard alone, so no site, and no proxy an organization's
 * policy puts in the guard's place, is given it.
 */
export function challengeAnswer(
  params: Record<string, unknown>,
  proxy: HostBrowserProxy,
  own = false,
): Record<string, string> {
  const { source, origin } = challengeOf(params);
  // The network's own proxy in the person's Chrome is theirs to answer.
  if (own && source === "Proxy") return { response: "Default" }; // i18n-exempt: Chrome's protocol value, never shown
  return source === "Proxy" && origin === `http://${proxy.host}:${proxy.port}`
    ? { response: "ProvideCredentials", username: proxy.username, password: proxy.password }
    : { response: "CancelAuth" };
}

/**
 * What a page in the person's own Chrome (docs/task-browser.md, "The
 * person's own Chrome") does in place of Chrome's browser session, which an
 * extension never reaches.
 */
export type OwnChromePage = {
  /** A click in the page asked for a window, which Chrome was told to refuse: the engine opens a tab of its own there. */
  popup: (url: string) => void;
  /** The names its pages open no socket to (`HostOwnChromeOpen.keepsFrom`). */
  keepsFrom: readonly string[];
  /** The page's top document is a file, read whole from its paused answer, or nothing when it broke off. */
  file: (offer: HostDownloadOffer, body: Buffer | undefined) => void;
  /** Give a file field these files: no path reaches another program's browser. */
  setFiles: (
    target: { node: number; sessionId: string | undefined },
    paths: readonly string[],
  ) => Promise<void>;
};

export type ChromePageInput = {
  pipe: Pick<CdpPipe, "send">;
  sessionId: string;
  targetId: string;
  events: HostPageEvents;
  /** The browser's policy, proxy and refusals: its first page's open. */
  open: HostBrowserOpen;
  /** What Chrome's browser session knows a paused call the core let on by (`computerCalls.ts`). */
  mark?: (params: Record<string, unknown>) => { name: string; value: string }[];
  viewport: HostBrowserViewport;
  cookies: HostBrowserCookies;
  clipboard: PageClipboard;
  /** Chrome's own clipboard, where it cannot reach the computer's (`ProtocolPage.ownClipboard`). */
  ownClipboard?: OwnClipboard;
  /** What the page's browser was let use (docs/task-browser.md, "A site's asks"). */
  grants: AskGrants;
  /**
   * Pictures come from the page's picture stream, never Chrome's screenshot,
   * which Chrome on Windows leaves unanswered every other time.
   */
  pictureFromStream: boolean;
  /** Bring the page's own window forward, or put it back out of sight; absent where it has none. */
  showWindow?: (shown: boolean) => Promise<void>;
  /**
   * Whether Chrome asks about an address only another app could open, in a
   * question that stops the page taking input: on macOS and Windows only when
   * an app on the browser's computer claims it, and on Linux always.
   */
  claims: (url: string) => boolean;
  own?: OwnChromePage;
  /** How the page goes: its whole browser for the first page, its tab for a second one. */
  close: () => void;
};

export type ChromePage = {
  page: HostBrowserPage;
  /** An event from this page's session or a frame or worker attached under it. */
  message: (method: string, params: Record<string, unknown>, sessionId: string) => void;
  /** A worker of the page's browser Chrome attached on its own: its requests are this page's to judge. */
  adopt: (sessionId: string, url?: string) => void;
  /** Chrome changed the page's address or title. */
  info: (info: { url?: string; title?: string }) => void;
  /** The page went without the core closing it: crashed, closed in Chrome, or Chrome is gone. */
  gone: (reason: string) => void;
  /** A page another page opened closed itself, as a bank's check does once answered. */
  closedItself: () => void;
  /** Whether a frame id is one of this page's, for a download it started. */
  hasFrame: (frameId: string) => boolean;
  /** Whether a file the page offers is the task's. */
  givesFile: (url: string) => boolean;
  /** Settles once Chrome has answered every command that prepared the page; fails if one failed. */
  prepared: Promise<void>;
  /** Let the page run, once the engine hears its events. */
  run: () => Promise<void>;
  /** What an expression reads in the page's own document, as the built-in engine's page answers it. */
  evaluate: (expression: string) => Promise<unknown>;
};

type LoadWait = {
  resolve: (outcome: HostLoadOutcome) => void;
  failed?: string;
  /** A certificate, one that did not verify or one a site asked for, ended the load: Chrome then calls it aborted. */
  certificate?: string;
};

/**
 * Make a page Chrome has attached and holds before its first document
 * runs: hear its requests and prepare it as every engine does. The engine
 * lets it run once it hears the page's events (`run`).
 */
export async function driveChromePage(input: ChromePageInput): Promise<ChromePage> {
  const { sessionId, targetId, events, open } = input;
  // The extension in the person's Chrome is sent a script's name, and writes the text itself.
  const pipe: ChromePageInput["pipe"] = input.own
    ? input.pipe
    : {
        send: (method, params, to) => input.pipe.send(method, params && withScriptText(params), to),
      };
  // No session is the page's own document, as on the built-in engine; a
  // frame from another site is reached through its own.
  const toChrome: SessionSend = (method, params, to) =>
    pipe.send(method, params ?? {}, to ?? sessionId);
  const shared: ProtocolPage = {
    sendTo: (method, params, to) => tops.command(method, () => toChrome(method, params, to)),
    events,
    onRefused: open.onRefused,
    allow: open.allow,
    grants: input.grants,
    alive: () => !closed,
    url: () => url,
    clipboard: input.clipboard,
    ...(input.ownClipboard ? { ownClipboard: input.ownClipboard } : {}),
    ...(input.own
      ? {
          sealed: {
            tell: (told, at, from) => {
              if (told === "file") takeLinked(at);
              else if (told === "tab") input.own?.popup(at);
              else posted = { url: at, from: from ?? sessionId, until: Date.now() + POSTED_MS };
            },
            keepsFrom: input.own.keepsFrom,
          },
        }
      : {}),
  };
  /** A file the page's link gives, asked for as the page's own move and taken from its answer, which a page shown would not be. */
  let linked: { url: string; networkId?: string } | undefined;
  const takeLinked = (at: string): void => {
    if (!/^https?:/.test(at)) {
      open.onRefused({ kind: "page-file", url: at });
      return;
    }
    linked = { url: at };
    void send("Page.navigate", { url: at }).catch(() => undefined);
  };
  /** A form the page is sending to a new window, which the window asked for next is for. */
  let posted: { url: string; from: string; until: number } | undefined;
  /** A window the page's click asked for, which Chrome was told to refuse. */
  const windowAsked = (to: string, from: string): void => {
    const form = posted;
    posted = undefined;
    // Opened again, the address would be asked for without the form's fields.
    if (form?.url === to && form.from === from && Date.now() < form.until)
      open.onRefused({ kind: "form-window", url: to });
    else input.own?.popup(to);
  };
  const send = pageSend(shared);
  // A frame Chrome could not prepare stays held: its preparation is what
  // holds its own frames and workers for the core.
  const state = protocolState(shared, input.viewport, true);
  let closed = false;
  let url = "";
  let title = "";
  // Chrome tells a target's title only now and then, so the page's own title
  // is read once its document is in and again when it finishes loading.
  const readTitle = (): void => {
    void send("Runtime.evaluate", { expression: namedScript("title"), returnByValue: true })
      .then((answer) => {
        const value = (answer as { result?: { value?: unknown } }).result?.value;
        if (typeof value === "string" && value) title = value;
      })
      .catch(() => undefined);
  };
  // Chrome shows its own page in place of one that did not load.
  let chromesOwn = false;
  let lastNav = "";
  let loading = false;
  let lastStatus: number | undefined;
  // The last document request's method, and whether the page answers a sent form.
  let documentMethod = "GET";
  let formAnswer = false;
  // Whether the page's documents load under the return's policy.
  let returned = false;
  // Whether Chrome tells the page of a certificate error before it ends the request.
  let certificatesHeard = false;
  const frames = new PageFrameIds(targetId);
  const makers = new RequestMakers(targetId);
  // In the person's own Chrome no service worker answers and no page is made
  // ahead, and the core itself leaves a page Chrome kept whole as it is told of.
  const asksOfAnswers = input.own === undefined;
  const tops = new TopDocuments(
    targetId,
    (at) => open.allow({ url: at, topLevel: true, frame: false }),
    toChrome,
    () => {
      readTitle();
      void restream(send, state);
    },
  );
  const documents = new Set<string>();
  const requestUrls = new Map<string, string>();
  /** Every request with no answer yet, of the page and each frame and worker under it, by its session and id. */
  const unanswered = new Map<string, { url: string; from: string }>();
  const loadWaits = new Set<LoadWait>();
  const watchAgain = (): void => {
    if (state.watcher) screencast(send, state);
  };
  const stopped = (): void => {
    loading = false;
    for (const wait of [...loadWaits]) {
      loadWaits.delete(wait);
      wait.resolve(outcomeOf(wait));
    }
  };
  /**
   * Resolves when the page stops loading, with how the top frame's load
   * ended; with a bound, no later than that. A load the crewmate asked for
   * has none, as the built-in engine's has none.
   */
  const nextLoad = (bound?: number): Promise<HostLoadOutcome> =>
    new Promise((resolve) => {
      const wait: LoadWait = {
        resolve: (outcome) => {
          if (timer) clearTimeout(timer);
          resolve(outcome);
        },
      };
      const timer =
        bound === undefined
          ? undefined
          : setTimeout(() => {
              loadWaits.delete(wait);
              resolve(outcomeOf(wait));
            }, bound);
      loadWaits.add(wait);
    });

  /** A request of this page, a frame or a worker under it: the core's `allow`, then on or refused. */
  const paused = (params: Record<string, unknown>, from: string): void => {
    const request = params.request as { url: string };
    const top = params.resourceType === "Document" && params.frameId === targetId;
    const frame = params.resourceType === "Document" && !top;
    const requestId = String(params.requestId);
    if (params.responseStatusCode !== undefined || params.responseErrorReason !== undefined) {
      answered(params, request.url, top, requestId, from);
      return;
    }
    if (top && linked && linked.networkId === undefined) {
      // The move that follows is the link's own, or another that took its place.
      linked =
        linked.url === request.url ? { ...linked, networkId: String(params.networkId) } : undefined;
    }
    if (top) {
      decide(params, from, tops.request(String(params.networkId), request.url), true);
      return;
    }
    const judge = (page?: string): void =>
      decide(
        params,
        from,
        open.allow({ url: request.url, topLevel: false, frame, ...(page ? { page } : {}) }),
      );
    if (makerDecides(request.url)) makers.judge(params, from, judge);
    else judge();
  };
  const decide = (
    params: Record<string, unknown>,
    from: string,
    allowed: boolean,
    top = false,
  ): void => {
    const request = params.request as {
      url: string;
      method: string;
      headers?: Record<string, string>;
    };
    const requestId = String(params.requestId);
    if (!allowed) {
      void pipe
        .send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }, from)
        .catch(() => undefined);
      return;
    }
    if (top) documentMethod = request.method;
    const added = open.headers?.(request.url) ?? [];
    const set = [...added, ...(input.mark?.(params) ?? [])];
    void pipe
      .send(
        "Fetch.continueRequest",
        set.length === 0
          ? { requestId }
          : { requestId, headers: withHeaders(request.headers ?? {}, set) },
        from,
      )
      .catch(() => undefined);
  };

  /**
   * A document's answer, paused before Chrome follows it: a redirect to an
   * address only another app could open ends as aborted, which leaves the
   * page where it was, as the built-in engine's refused redirect does, and
   * the core is asked so it hears of it, with the address that answered as
   * the move's maker, a page's own as a frame's: a frame of another site
   * may send the whole page to an address that redirects there. Ended as
   * blocked instead, it would leave Chrome's own error page. From the
   * page's return from the blank page until new input reaches it, a page's
   * answer gets the return's policy added; every other answer goes on as it
   * came.
   */
  const answered = (
    params: Record<string, unknown>,
    requestUrl: string,
    top: boolean,
    requestId: string,
    session: string,
  ): void => {
    const status = Number(params.responseStatusCode ?? 0);
    const headers = (params.responseHeaders ?? []) as { name: string; value: string }[];
    const location =
      status >= 300 && status < 400
        ? headers.find((header) => header.name.toLowerCase() === "location")?.value
        : undefined;
    const target = location === undefined ? undefined : resolved(location, requestUrl);
    if (target && opensAnotherApp(target)) {
      open.allow({ url: target, topLevel: top, page: requestUrl });
      void pipe
        // i18n-exempt: Chrome's protocol value, never shown
        .send("Fetch.failRequest", { requestId, errorReason: ABORTED }, session)
        .catch(() => undefined);
      return;
    }
    const shown = input.own && top && status >= 200 && location === undefined;
    if (shown && status !== 204 && status !== 205) {
      const given = linked !== undefined && linked.networkId === String(params.networkId);
      if (given) linked = undefined;
      if (given && status >= 400) {
        open.onRefused({ kind: "page-file", url: requestUrl });
        void failRequest(requestId, ABORTED, session);
        return;
      }
      const kind = given ? "file" : shownAs(headers);
      if (kind === "page") {
        // A page goes on under a policy only the extension can add, or not at all.
        void pipe
          .send(ANSWER_SEALED, { requestId, returned }, session)
          .catch(() => failRequest(requestId, ABORTED, session));
        return;
      }
      if (kind === "file") {
        void takeFile(requestUrl, headers, requestId, session);
        return;
      }
    }
    if (returned && status >= 200 && location === undefined && holdsFrames(headers)) {
      void underPolicy(params, requestId, session).catch(() =>
        pipe.send("Fetch.continueRequest", { requestId }, session).catch(() => undefined),
      );
      return;
    }
    void pipe.send("Fetch.continueRequest", { requestId }, session).catch(() => undefined);
  };

  const failRequest = (requestId: string, errorReason: string, session: string): Promise<unknown> =>
    pipe.send("Fetch.failRequest", { requestId, errorReason }, session).catch(() => undefined);

  /**
   * A file the page's top document answered with, taken from the paused
   * answer: let on, it would go to the person's own downloads. Ended as
   * aborted, it leaves the page where it was, as a download does.
   */
  const takeFile = async (
    from: string,
    headers: Header[],
    requestId: string,
    session: string,
  ): Promise<void> => {
    const offer = {
      url: from,
      name: fileNameOf(headers, from),
      bytes: Number(headerOf(headers, "content-length") ?? 0) || 0,
    };
    let large = offer.bytes > FILE_BYTES;
    const body = large
      ? undefined
      : await pipe
          .send<{ body: string; base64Encoded: boolean }>(
            "Fetch.getResponseBody",
            { requestId },
            session,
          )
          .then((read) => Buffer.from(read.body, read.base64Encoded ? "base64" : "utf8"))
          .catch((error: Error) => {
            large = error.message === TOO_LARGE;
            return undefined;
          });
    await failRequest(requestId, ABORTED, session);
    if (large) open.onRefused({ kind: "file-size", url: from });
    else input.own?.file(offer, body);
  };

  /** A page's answer given whole with the return's policy added (`./answerWhole.ts`). */
  const underPolicy = async (
    params: Record<string, unknown>,
    requestId: string,
    session: string,
  ): Promise<void> => {
    const body = await pipe.send<{ body: string; base64Encoded: boolean }>(
      "Fetch.getResponseBody",
      { requestId },
      session,
    );
    await pipe.send("Fetch.fulfillRequest", answerWhole(params, body, [RETURN_POLICY]), session);
  };

  /**
   * Chrome started a move to an address only another app could open, one
   * the page's guard could not cancel, such as a frame written in the page
   * itself. The core is asked so it hears of it, with no maker, so it is
   * only told: Chrome's report names none, and the moving frame's own
   * origin is no answer. Such a move is one the guard cannot see, such as
   * that frame or a script's `form.submit()`, or one another origin's
   * document made, which the guard never hears (the HTML standard's
   * navigate event fires only for a maker that may read the moving
   * document), such as a frame of another site moving a frame of the
   * page's site it embeds, or the whole page by its `target=_top` link;
   * the moved frame's own origin would credit the page's site with such a
   * move. When an app on this computer claims the address, Chrome's
   * question about it stops the page taking input until someone answers it
   * in Chrome's own window; a reload keeps that question and a move to
   * another document closes it, so the page goes to a blank page and back,
   * and its documents load under the return's policy until new input
   * reaches it. An ask the policy does not reach comes again each time the
   * page comes back, so this too runs once until then, and never on a page
   * that answers a sent form, which going back would send again.
   */
  let recovers = true;
  const startedApp = (params: Record<string, unknown>, from: string): void => {
    const to = String(params.url ?? "");
    if (!opensAnotherApp(to)) return;
    open.allow({ url: to, topLevel: from === sessionId && params.frameId === targetId });
    if (!recovers || formAnswer || !input.claims(to)) return;
    recovers = false;
    const at = url;
    setTimeout(() => {
      void recover(at).catch(() => undefined);
    }, RECOVER_AFTER_MS);
  };
  const recover = async (at: string): Promise<void> => {
    if (closed || url !== at || formAnswer) return;
    const blank = nextLoad(SETTLE_MS);
    await send("Page.navigate", { url: "about:blank" });
    await blank;
    const { currentIndex, entries } = await send<{
      currentIndex: number;
      entries: { id: number }[];
    }>("Page.getNavigationHistory");
    const back = entries[currentIndex - 1];
    if (!back || closed) return;
    returned = true;
    await send("Page.navigateToHistoryEntry", { entryId: back.id });
  };
  /** Input reached the page, so its next ask for another app is a new one. */
  const inputCame = (): void => {
    if (input.own && chromesOwn) {
      // Its page for a certificate that did not verify has a way past it, which no task takes.
      throw new Error(
        // i18n-exempt: served to the model
        "This page did not load: Chrome shows its own page in its place, which takes no input.",
      );
    }
    recovers = true;
    returned = false;
  };

  /**
   * A sign-in Chrome asks for: the guard's, answered with this browser's own
   * sign-in, or a site's own sign-in box, refused and told to the core.
   */
  const authRequired = (params: Record<string, unknown>, from: string): void => {
    const requestId = String(params.requestId);
    const request = params.request as { url: string };
    void pipe
      .send(
        "Fetch.continueWithAuth",
        {
          requestId,
          authChallengeResponse: challengeAnswer(params, open.proxy, input.own !== undefined),
        },
        from,
      )
      .catch(() => undefined);
    if (challengeOf(params).source === "Server")
      open.onRefused({ kind: "sign-in-box", url: request.url });
  };

  /**
   * A worker runs once its requests are heard and the workers it starts are
   * held as it is; one that could not be prepared stays held, so nothing it
   * asks for skips the core. A dedicated worker's requests are heard by the
   * frame that started it, since Chrome pauses none in the worker itself.
   */
  const hold = (worker: string, dedicated = false): Promise<unknown> =>
    (dedicated ? hearRequests(worker) : intercept(worker))
      .then(() =>
        pipe.send(
          "Target.setAutoAttach",
          { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
          worker,
        ),
      )
      .then(
        () =>
          input.own &&
          pipe.send(
            "Runtime.evaluate",
            { expression: namedScript("sockets", input.own.keepsFrom), returnByValue: true },
            worker,
          ),
      )
      .then(() => pipe.send("Runtime.runIfWaitingForDebugger", {}, worker));

  /**
   * Hear a frame or worker tell of the requests it makes, which names their
   * maker (`requestMakers.ts`). One that cannot tell still runs: its requests
   * are then judged by the origin Chrome sends with them. No body is ever
   * read: one byte is the least a request's can be (`prepareProtocolPage`),
   * and without a limit of none Chrome keeps up to 200 MB of answers for each.
   */
  const hearRequests = (from: string): Promise<unknown> =>
    pipe
      .send(
        "Network.enable",
        { maxPostDataSize: 1, maxTotalBufferSize: 0, maxResourceBufferSize: 0 },
        from,
      )
      .catch(() => undefined);

  /** Hear a session's requests and sign-ins: this page's own, or a frame's or worker's under it. */
  const intercept = (from: string): Promise<unknown> =>
    pipe.send(
      "Fetch.enable",
      {
        handleAuthRequests: true,
        // i18n-exempt: Chrome's protocol values, never shown
        patterns: [
          { urlPattern: "*", requestStage: "Request" },
          { urlPattern: "*", resourceType: "Document", requestStage: "Response" },
        ],
      },
      from,
    );

  /** A site's service worker answers some loads before anything can hold them, so none is asked. */
  const pastServiceWorkers = (from: string): Promise<unknown> =>
    pipe.send("Network.setBypassServiceWorker", { bypass: true }, from);

  const followRequest = (method: string, params: Record<string, unknown>, from: string): void => {
    const key = `${from} ${String(params.requestId)}`;
    if (method === "Network.requestWillBeSent") {
      unanswered.set(key, { url: String((params.request as { url?: string }).url), from });
    } else if (
      method === "Network.responseReceived" ||
      method === "Network.loadingFinished" ||
      method === "Network.loadingFailed"
    ) {
      unanswered.delete(key);
    } else if (method === "Target.detachedFromTarget") {
      for (const [held, request] of unanswered) {
        if (request.from === params.sessionId) unanswered.delete(held);
      }
    }
  };

  /**
   * Chrome asks in its own window, where nobody answers, and the page answers
   * nothing until it is asked no more: ending the page's loads takes the
   * question away, with whatever else the page was still loading.
   */
  const certificateAsked = (asker: { host: string; port: number }): void => {
    const waiting = [...unanswered.values()].find(({ url: at }) => leadsTo(at, asker));
    if (closed || !waiting) return;
    if ([...documents].some((id) => leadsTo(requestUrls.get(id) ?? "", asker))) {
      for (const wait of loadWaits) wait.certificate = CLIENT_CERTIFICATE_REFUSED;
    }
    open.onRefused({ kind: "client-certificate", url: waiting.url });
    void send("Page.stopLoading").catch(() => undefined);
  };

  /** Whether a request is for a document of the top frame. */
  const ofTop = (params: Record<string, unknown>): boolean =>
    documents.has(String(params.requestId)) ||
    (params.type === "Document" && params.frameId === targetId);

  const message = (method: string, params: Record<string, unknown>, from: string): void => {
    if (method === "Fetch.requestPaused") {
      paused(params, from);
      return;
    }
    if (method === "Fetch.authRequired") {
      authRequired(params, from);
      return;
    }
    if (method === "Page.frameStartedNavigating") {
      if (!tops.held) startedApp(params, from);
      return;
    }
    if (input.own) {
      if (method === "Page.windowOpen") {
        // Only a click's: Chrome refuses a window a page opens by itself.
        if (params.userGesture === true) windowAsked(String(params.url ?? ""), from);
        return;
      }
      // Chrome's own word for the window the engine opens in its place.
      if (method === "Log.entryAdded" && sealWord(params)) return;
    }
    const frame = from === sessionId ? undefined : from;
    followRequest(method, params, from);
    frames.onEvent(method, params);
    makers.onEvent(method, params, from);
    if (asksOfAnswers && !frame) tops.onEvent(method, params);
    // i18n-exempt: the domain of Chrome's protocol, never shown
    if (!tops.tells(method) && !(method.startsWith("Network.") && ofTop(params))) {
      // A dialog nobody hears of would keep the page where it is.
      if (method === "Page.javascriptDialogOpening") {
        const accept = params.type === "beforeunload";
        void toChrome("Page.handleJavaScriptDialog", { accept }, from).catch(() => undefined);
      }
      return;
    }
    // A frame's or worker's own requests are told only so their maker is known.
    // i18n-exempt: the domain of Chrome's protocol, never shown
    if (frame && method.startsWith("Network.")) return;
    if (method === "Target.attachedToTarget") {
      // A frame in another process, or a worker: its requests are asked of
      // the core too, before it runs. A frame is then prepared as the page
      // is, which holds its own frames and workers the same way; a worker
      // holds the workers it starts.
      // One whose requests could not be heard stays held.
      const child = String(params.sessionId);
      const info = params.targetInfo as
        | { type?: string; targetId?: string; url?: string }
        | undefined;
      if (info?.type === "iframe") {
        void (input.own ? pastServiceWorkers(child) : Promise.resolve())
          .then(() => intercept(child))
          .then(() => hearRequests(child))
          .then(() => state.frames.onEvent(method, params, frame))
          .catch(() => undefined);
      } else {
        makers.worker(child, info?.url);
        void hold(child, info?.type === "worker").catch(() => undefined);
      }
      return;
    }
    if (method === "Target.detachedFromTarget") {
      void state.frames.onEvent(method, params, frame).catch(() => undefined);
      return;
    }
    if (protocolMessage(shared, state, method, params, frame)) {
      if (method === "Network.requestWillBeSent") {
        const request = params.request as { url: string };
        const id = String(params.requestId);
        requestUrls.set(id, request.url);
        if (params.type === "Document" && params.frameId === targetId) documents.add(id);
      } else if (method === "Network.responseReceived") {
        const id = String(params.requestId);
        if (documents.has(id)) {
          const response = params.response as { status: number };
          lastStatus = response.status > 0 ? response.status : undefined;
        }
      } else if (method === "Network.loadingFailed") {
        const id = String(params.requestId);
        const failed = String(params.errorText ?? "");
        const at = requestUrls.get(id) ?? "";
        if (!certificatesHeard && failed.startsWith("net::ERR_CERT_")) {
          open.onRefused({ kind: "certificate", url: at, code: failed });
        }
        if (documents.has(id) && params.canceled !== true) {
          for (const wait of loadWaits) wait.failed = loadCode(failed);
          // A load that failed answers a form only if it was one.
          formAnswer = documentMethod === "POST";
        }
        requestUrls.delete(id);
        documents.delete(id);
      }
      return;
    }
    // The rest is the page's own: a frame's or a worker's tells nothing more.
    if (frame) return;
    if (method === "Network.loadingFinished") {
      const id = String(params.requestId);
      requestUrls.delete(id);
      documents.delete(id);
      return;
    }
    if (method === "Page.frameStartedLoading") {
      if (params.frameId === targetId) loading = true;
      return;
    }
    if (method === "Page.frameStoppedLoading") {
      if (params.frameId === targetId && !tops.atRefused) stopped();
      return;
    }
    if (method === "Page.frameNavigated") {
      const frame = params.frame as {
        id: string;
        loaderId: string;
        parentId?: string;
        url: string;
        urlFragment?: string;
        unreachableUrl?: string;
      };
      if (frame.parentId || frame.id !== targetId) return;
      const failed = frame.unreachableUrl !== undefined;
      if (asksOfAnswers && !tops.shows(frame.loaderId, frame.url, failed)) return;
      // Chrome's own page for a load that failed is no new document of the
      // site's: the built-in engine reports none either.
      if (frame.unreachableUrl) {
        url = frame.unreachableUrl;
        chromesOwn = true;
        events.onLoadFailed(url);
        return;
      }
      url = `${frame.url}${frame.urlFragment ?? ""}`;
      chromesOwn = false;
      // A redirect that changes POST to GET is an ordinary page again.
      formAnswer = documentMethod === "POST";
      // A full load is a new document even at the same address, so refs from
      // before a reload are gone.
      lastNav = url;
      events.onNavigated(url);
      watchAgain();
      return;
    }
    if (method === "Page.navigatedWithinDocument") {
      if (params.frameId !== targetId) return;
      // A same-document move is told as a move; the same address twice is one move.
      const next = String(params.url);
      url = next;
      readTitle();
      if (next === lastNav) return;
      lastNav = next;
      events.onNavigated(next, true);
      return;
    }
    if (method === "Page.domContentEventFired") {
      readTitle();
      return;
    }
    if (method === "Page.loadEventFired") {
      readTitle();
      watchAgain();
      return;
    }
    if (method === "Security.certificateError") {
      // Never past a certificate error: the request ends, with no page of
      // Chrome's offering to go on anyway.
      void toChrome("Security.handleCertificateError", {
        eventId: params.eventId,
        action: "cancel",
      }).catch(() => undefined);
      const at = String(params.requestURL ?? "");
      const code = String(params.errorType ?? "ERR_CERT_INVALID");
      if ([...documents].some((id) => requestUrls.get(id) === at)) {
        for (const wait of loadWaits) wait.certificate = code;
      }
      open.onRefused({
        kind: "certificate",
        url: at,
        code: `net::${code}`,
      });
      return;
    }
    if (method === "Inspector.targetCrashed") {
      gone("crashed");
    }
  };

  const gone = (reason: string): void => {
    if (closed) return;
    closed = true;
    makers.close();
    tops.close();
    state.watcher = undefined;
    endAsks(state);
    stopped();
    events.onGone(reason);
  };
  const closedItself = (): void => {
    if (closed) return;
    closed = true;
    makers.close();
    tops.close();
    state.watcher = undefined;
    endAsks(state);
    stopped();
    events.onClosed();
  };

  // Every command that prepares the page goes now, in order, and none waits
  // for its answer: Chrome answers some only once the page runs, as a page a
  // form opened with its answer does, and the page runs only after them
  // (`run`), so each still takes effect before its first request.
  const sent: Promise<unknown>[] = [];
  const queued: ProtocolPage = {
    ...shared,
    sendTo: <T = Record<string, unknown>>(
      method: string,
      params?: Record<string, unknown>,
      to?: string,
    ): Promise<T> => {
      sent.push(toChrome(method, params, to));
      return Promise.resolve({} as T);
    },
  };
  const queue = pageSend(queued);
  sent.push(intercept(sessionId));
  if (input.own) {
    sent.push(pastServiceWorkers(sessionId));
    // A page Chrome loads ahead of a click would load before this page's rules reach it.
    sent.push(send("Page.setPrerenderingAllowed", { isAllowed: false }));
  }
  // A frame in another process and a worker are held until their requests are heard.
  await prepareProtocolPage(queued, state);
  void queue("Inspector.enable");
  // A certificate that does not verify comes here first, so the request ends
  // before Chrome draws its page that offers to go on anyway. A Chrome
  // without that command still never goes on: its failed load is told.
  // An extension has no such command, and never needs one: `certificatesHeard` stays false.
  if (!input.own) {
    void queue("Security.enable");
    sent.push(
      toChrome("Security.setOverrideCertificateErrors", { override: true })
        .then(() => {
          certificatesHeard = true;
        })
        .catch(() => undefined),
    );
  }
  const prepared = Promise.all(sent).then(() => undefined);
  // The engine waits for it once the page runs; until then a failure waits too.
  prepared.catch(() => undefined);

  const commands = protocolCommands(shared, state);
  const drawn = (): Promise<unknown> => pageDrawn(send);
  // The crewmate's own move: it waits for a page on its way past a refused
  // address, and one that reaches such an address ends with its load's outcome.
  // Every other one starts in the caller's own turn.
  const past = (): Promise<void> => tops.ready().catch(() => undefined);
  const page: HostBrowserPage = {
    cookies: input.cookies,
    storage: pageStorage(send, true, async (origin) => {
      await send("Storage.clearDataForOrigin", { origin, storageTypes: "local_storage" });
    }),
    session: pageStorage(send, false, async () => undefined),
    url: () => url,
    title: () => title,
    load: async (next) => {
      if (tops.held) await past();
      lastStatus = undefined;
      const done = nextLoad();
      let answer: { errorText?: string; loaderId?: string };
      try {
        answer = await toChrome<{ errorText?: string; loaderId?: string }>("Page.navigate", {
          url: next,
        });
      } catch (error) {
        stopped();
        return { ok: false, code: error instanceof Error ? error.message : String(error) };
      }
      if (answer.errorText && !tops.atRefused) {
        stopped();
        const outcome = await done;
        return outcome.ok ? { ok: false, code: loadCode(answer.errorText) } : outcome;
      }
      // A move within the document loads nothing, yet Chrome tells of the
      // move's own stop only after answering it, at times in a later read of
      // the pipe; a wait ended before that stop would leave it to end the
      // next open's wait while the old page is still there.
      let bound: ReturnType<typeof setTimeout> | undefined;
      if (!answer.loaderId) {
        if (loading) bound = setTimeout(stopped, SETTLE_MS);
        else stopped();
      }
      const outcome = await done;
      if (bound) clearTimeout(bound);
      if (!outcome.ok) return outcome;
      return lastStatus === undefined ? { ok: true } : { ok: true, status: lastStatus };
    },
    history: async (direction) => {
      const { currentIndex, entries } = await send<{
        currentIndex: number;
        entries: { id: number }[];
      }>("Page.getNavigationHistory");
      const entry = entries[direction === "back" ? currentIndex - 1 : currentIndex + 1];
      if (!entry) return { ok: false, code: "no-history" };
      if (tops.held) await past();
      const done = nextLoad(SETTLE_MS);
      await toChrome("Page.navigateToHistoryEntry", { entryId: entry.id });
      return done;
    },
    reload: async () => {
      if (formAnswer) return { ok: false, code: FORM_RESEND };
      if (tops.held) await past();
      const done = nextLoad(SETTLE_MS);
      await toChrome("Page.reload");
      return done;
    },
    certificateAsked,
    settle: async () => {
      if (closed || !loading) return;
      await nextLoad(SETTLE_MS);
    },
    ...commands,
    capture: (options) =>
      besideStill(state, () =>
        withinCapture(
          (signal) =>
            input.pictureFromStream
              ? streamCapture(send, state, commands.box, options, signal)
              : commands.capture(options),
          input.own ? DREW_NOTHING : undefined,
        ),
      ),
    // Where the browser may never answer a screenshot of a hidden window, nothing asks for one.
    still: async () => (input.pictureFromStream ? undefined : commands.still()),
    // Chrome drops a pointer event that reaches a new document before its
    // first frame, so pointer input waits for the page to draw.
    click: async (point) => {
      await drawn();
      inputCame();
      await commands.click(point);
    },
    hover: async (point) => {
      await drawn();
      await commands.hover(point);
    },
    clearPoint: async (target) => {
      await drawn();
      return commands.clearPoint(target);
    },
    drag: async (source, destination, options) => {
      await drawn();
      inputCame();
      return commands.drag(source, destination, options);
    },
    insertText: async (text) => {
      inputCame();
      await commands.insertText(text);
    },
    typeKeys: async (target, text, withinMs) => {
      inputCame();
      return commands.typeKeys(target, text, withinMs);
    },
    press: async (key) => {
      inputCame();
      await commands.press(key);
    },
    input: async (each, options) => {
      inputCame();
      return commands.input(each, options);
    },
    watch: (onFrame) => {
      state.watcher = onFrame;
      screencast(send, state);
      return () => {
        if (state.watcher !== onFrame) return;
        state.watcher = undefined;
        if (!closed) void send("Page.stopScreencast").catch(() => undefined);
      };
    },
    resize: async (next) => {
      const still = stillDone(state);
      if (still) await still;
      if (closed) return;
      if (next.width === state.size.width && next.height === state.size.height) return;
      // Chrome's own bars take part of its window, so the page is sized, never the window.
      state.size = { width: next.width, height: next.height };
      await layOut(send, state);
      if (!closed) await restream(send, state);
    },
    ...(input.showWindow ? { showWindow: input.showWindow } : {}),
    close: () => {
      if (closed) return;
      closed = true;
      makers.close();
      tops.close();
      state.watcher = undefined;
      endAsks(state);
      stopped();
      input.close();
    },
  };

  const { own } = input;
  if (own) {
    page.setFiles = async (target, paths) => {
      const at = state.frames.placeOf(target);
      if (!at) throw new Error("That element's frame is gone.");
      await own.setFiles(at, paths);
    };
  }

  return {
    page,
    message,
    adopt: (worker, address) => {
      makers.worker(worker, address);
      void hold(worker).catch(() => undefined);
    },
    info: (next) => {
      if (next.title !== undefined && !tops.held) title = next.title;
      // The address comes from the page's own navigation; Chrome's target
      // address fills it only before the first one.
      if (next.url !== undefined && !url) url = next.url;
    },
    gone,
    closedItself,
    hasFrame: (frameId) => frames.has(frameId),
    givesFile: (url) => tops.givesFile(url),
    prepared,
    run: async () => {
      await send("Runtime.runIfWaitingForDebugger");
    },
    evaluate: async (expression) => {
      const answer = await send<{
        result?: { value?: unknown };
        exceptionDetails?: { text?: string; exception?: { description?: string } };
      }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      const failed = answer.exceptionDetails;
      if (failed) throw new Error(failed.exception?.description ?? failed.text ?? "script failed");
      return answer.result?.value;
    },
  };
}

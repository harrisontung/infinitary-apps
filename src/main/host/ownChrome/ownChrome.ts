import { chmod, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { basename, dirname, extname } from "node:path";
import { contentTypeOf } from "@core/forge/releaseFile";
import {
  type HostBrowserPage,
  type HostOwnChrome,
  type HostOwnChromeGap,
  type HostOwnChromeOpen,
  HostOwnChromeRefused,
  type HostPageEvents,
} from "@core/host";
import { type Identity, openChannel } from "@shared/ownChrome/channel";
import { FILE_BYTES, type FromExtension } from "@shared/ownChrome/wire";
import { type ChromePage, driveChromePage, pictureFromStream } from "../chrome/chromePage";
import { namedScript } from "../namedScripts";
import { AskGrants, type PageClipboard } from "../pageProtocol";
import { nativeFrame, nativeFrames } from "./nativeFrames";
import { OwnChromeLink } from "./ownChromeLink";

/**
 * The person's own Chrome as a task browser's engine (docs/task-browser.md,
 * "The person's own Chrome"). The relay Chrome starts joins this socket; the
 * extension at its far end proves itself and opens the tabs it is asked for,
 * and each is driven by the same page commands as a Chrome of the app's own
 * (`../chrome/chromePage.ts`). It never starts Chrome, and it reads nothing
 * of the person's: a page here answers no cookie and no storage.
 */

/** How long a tab has to open and answer, as long as a Chrome of the app's own has to start. */
const OPEN_MS = 20_000;

export type OwnChromeOptions = {
  /** Where the relay finds the app: a socket in a folder of this person's alone, or a pipe on Windows. */
  socket: string;
  platform: NodeJS.Platform;
  identity: () => Promise<Identity>;
  /** Whether an extension that proved itself is one the person joined to this app. */
  trusts: (key: string) => boolean | Promise<boolean>;
  /** Whether the person's Chrome runs, to say which of the two is missing. */
  chromeRuns: () => Promise<boolean>;
  clipboard: PageClipboard;
  /** Whether an app on this computer claims an address (`ChromePageInput.claims`). */
  claims: (url: string) => boolean;
  /** Stands in for `OPEN_MS` in a test. */
  openMs?: number;
  log?: (line: string) => void;
};

export type OwnChromeEngine = HostOwnChrome & {
  listen: () => Promise<void>;
  /** Lets the relay go: the extension then closes every tab it opened. */
  close: () => Promise<void>;
};

/** What a browser's own picker names more files by, which a site may ask for. */
const TYPES: Readonly<Record<string, string>> = {
  csv: "text/csv",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  html: "text/html",
  pdf: "application/pdf",
  svg: "image/svg+xml",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xml: "text/xml",
};

const refused = (): Promise<never> =>
  // i18n-exempt: the core asks none of these of a page in the person's own Chrome
  Promise.reject(new Error("The person's own Chrome gives no cookie and no storage"));
const NO_STORAGE = { read: refused, write: refused, clear: refused };

export function createOwnChrome(options: OwnChromeOptions): OwnChromeEngine {
  /** Each open way, oldest first: a person may have the extension in more than one profile. */
  const links = new Map<Socket, OwnChromeLink>();
  const sockets = new Set<Socket>();
  /** What the last extension to be turned away was turned away for, until one is let in. */
  let turnedAway: "other-version" | "not-trusted" | undefined;
  let server: Server | undefined;

  const joined = (socket: Socket, identity: Identity): void => {
    sockets.add(socket);
    const read = nativeFrames();
    const channel = openChannel({
      end: "app",
      identity,
      trusts: options.trusts,
      post: (message) => socket.write(nativeFrame(message)),
      onOpen: (open) => {
        if (socket.destroyed) return;
        turnedAway = undefined;
        links.set(socket, new OwnChromeLink(open));
      },
      onMessage: (message) => links.get(socket)?.receive(message as FromExtension),
      onRefused: ({ reason, message }) => {
        if (reason !== "not-proved") turnedAway = reason;
        options.log?.(message);
        socket.destroy();
      },
    });
    socket.on("data", (piece: Buffer) => {
      try {
        for (const message of read(piece)) channel.receive(message);
      } catch {
        socket.destroy();
      }
    });
    socket.on("error", () => undefined);
    socket.on("close", () => {
      sockets.delete(socket);
      const link = links.get(socket);
      links.delete(socket);
      link?.close();
    });
  };

  const gap = async (): Promise<HostOwnChromeGap | undefined> => {
    if (links.size > 0) return undefined;
    // What a Chrome that has since closed answered with is no reason now.
    if (!(await options.chromeRuns())) turnedAway = undefined;
    else return turnedAway ?? "no-extension";
    return "closed";
  };

  const giveFiles = async (
    send: (method: string, params: Record<string, unknown>) => Promise<unknown>,
    node: number,
    paths: readonly string[],
  ): Promise<void> => {
    const sizes = await Promise.all(paths.map(async (path) => (await stat(path)).size));
    if (sizes.reduce((sum, size) => sum + size, 0) > FILE_BYTES) {
      // i18n-exempt: served to the model
      throw new Error(
        `The person's own Chrome takes at most ${FILE_BYTES / 1024 / 1024} MB of files at once.`,
      );
    }
    const files = await Promise.all(
      paths.map(async (path) => ({
        name: basename(path),
        type: TYPES[extname(path).slice(1).toLowerCase()] ?? contentTypeOf(path),
        data: (await readFile(path)).toString("base64"),
      })),
    );
    const { object } = (await send("DOM.resolveNode", { backendNodeId: node })) as {
      object?: { objectId?: string };
    };
    if (!object?.objectId) throw new Error("That element is gone.");
    const { result, exceptionDetails } = (await send("Runtime.callFunctionOn", {
      objectId: object.objectId,
      functionDeclaration: namedScript("giveFiles"),
      arguments: [{ value: files }],
      returnByValue: true,
    })) as { result?: { value?: unknown }; exceptionDetails?: unknown };
    if (exceptionDetails !== undefined || result?.value !== true) {
      // i18n-exempt: served to the model
      throw new Error("The page's file field did not take the files.");
    }
  };

  const open = async (input: HostOwnChromeOpen): Promise<HostBrowserPage> => {
    const link = [...links.values()][0];
    if (!link) throw new HostOwnChromeRefused((await gap()) ?? "closed");
    const grants = new AskGrants();
    const pages = new Map<number, ChromePage>();
    /** Every tab asked for and not yet over, those still opening with them. */
    const tabs = new Set<number>();
    let ended = false;

    const leave = (tab: number): void => {
      pages.delete(tab);
      if (!tabs.delete(tab)) return;
      link.forget(tab);
      void link.ask({ do: "close", tab }).catch(() => undefined);
    };

    /** The browser is over: every tab it still has closes. */
    const end = (): void => {
      ended = true;
      const shown = [...pages.values()];
      for (const tab of [...tabs]) leave(tab);
      // i18n-exempt: read by the core, which says it in the catalog's words
      for (const page of shown) page.gone("closed");
    };

    /** One tab, opened within its time or not at all: one that opens later closes. */
    const tabOf = async (
      events: HostPageEvents,
      viewport: HostOwnChromeOpen["viewport"],
      first: boolean,
    ): Promise<ChromePage> => {
      const late = { now: false };
      let tab: number | undefined;
      let timer: NodeJS.Timeout | undefined;
      const over = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          late.now = true;
          if (tab !== undefined) leave(tab);
          reject(new HostOwnChromeRefused("no-tab"));
        }, options.openMs ?? OPEN_MS);
      });
      const opening = openTab(events, viewport, first, (made) => {
        tab = made;
        return !late.now;
      });
      return Promise.race([opening, over]).finally(() => clearTimeout(timer));
    };

    const openTab = async (
      events: HostPageEvents,
      viewport: HostOwnChromeOpen["viewport"],
      first: boolean,
      /** Told of the tab once it is there; whether it is still wanted. */
      made: (tab: number) => boolean,
    ): Promise<ChromePage> => {
      const { tab, version } = await link
        .ask<{ tab: number; version: string }>({ do: "open", ...input.group })
        .catch((error: Error) => {
          throw error.message === "no-window" ? new HostOwnChromeRefused("no-window") : error;
        });
      tabs.add(tab);
      if (!made(tab) || ended) {
        leave(tab);
        throw new Error("the tab opened too late");
      }
      const send = <T = Record<string, unknown>>(
        method: string,
        params: Record<string, unknown> = {},
        session?: string,
      ): Promise<T> =>
        link.ask<T>({
          do: "command",
          tab,
          ...(session === undefined || session === root ? {} : { session }),
          method,
          params,
        });
      let root = "";
      // Heard from the first moment, so a tab the person closes at once is known to be gone.
      let page: ChromePage | undefined;
      let over = false;
      link.listen(tab, {
        event: (method, params, session) => page?.message(method, params, session ?? root),
        ended: (how) => {
          over = true;
          pages.delete(tab);
          tabs.delete(tab);
          if (first || how === "cancelled") {
            if (!ended && how !== "lost") input.onStopped();
            page?.gone(how);
            end();
          } else if (how === "closed") page?.closedItself();
          else page?.gone(how);
        },
      });
      const close = (): void => {
        leave(tab);
        if (first) end();
      };
      try {
        const { frameTree } = await send<{ frameTree: { frame: { id: string } } }>(
          "Page.getFrameTree",
        );
        // i18n-exempt: a session's own name, never shown
        root = `tab ${tab}`;
        page = await driveChromePage({
          pipe: { send },
          sessionId: root,
          targetId: frameTree.frame.id,
          events,
          open: input,
          viewport,
          cookies: { all: refused, set: refused, remove: refused },
          clipboard: options.clipboard,
          grants,
          pictureFromStream: pictureFromStream(options.platform),
          showWindow: async (shown) => {
            if (shown) await link.ask({ do: "show", tab });
          },
          claims: options.claims,
          own: {
            popup: (url) => void popup(url),
            keepsFrom: input.keepsFrom,
            file: (offer, body) => void saved(offer, body),
            setFiles: ({ node, sessionId }, paths) =>
              giveFiles((method, params) => send(method, params, sessionId), node, paths),
          },
          close,
        });
        await page.run();
        await page.prepared;
      } catch (error) {
        close();
        throw error;
      }
      if (over || ended) {
        close();
        throw new Error("the tab closed as it opened");
      }
      if (first) page.page.engine = { kind: "chrome", version };
      page.page.storage = NO_STORAGE;
      page.page.session = NO_STORAGE;
      pages.set(tab, page);
      return page;
    };

    /** A page's click asked for a window: a tab of the task's own opens there, held by the same rules, with no opener. */
    const popup = async (url: string): Promise<void> => {
      if (ended) return;
      const allowed = input.onPopup(url);
      if (!allowed) return;
      const page = await tabOf(allowed.events, allowed.viewport, false).catch(() => undefined);
      if (!page) return;
      allowed.opened(page.page);
      await page.page.load(url).catch(() => undefined);
    };

    const saved = async (
      offer: Parameters<HostOwnChromeOpen["onDownload"]>[0],
      body: Buffer | undefined,
    ): Promise<void> => {
      const target = input.onDownload({ ...offer, bytes: body?.length ?? offer.bytes });
      if (!target) return;
      if (!body) {
        target.done({ state: "interrupted", bytes: 0 });
        return;
      }
      await writeFile(target.path, body).then(
        () => target.done({ state: "completed", bytes: body.length }),
        () => target.done({ state: "interrupted", bytes: 0 }),
      );
    };

    try {
      return (await tabOf(input, input.viewport, true)).page;
    } catch (error) {
      if (error instanceof HostOwnChromeRefused) throw error;
      // i18n-exempt: a log line
      options.log?.(`A tab did not open: ${error instanceof Error ? error.message : error}`);
      throw new HostOwnChromeRefused((await gap()) ?? "no-tab");
    }
  };

  return {
    ready: () => links.size > 0,
    gap,
    open,
    listen: async () => {
      const identity = await options.identity();
      if (options.platform !== "win32") {
        // The folder is this person's alone, so no one else's program can join.
        await mkdir(dirname(options.socket), { recursive: true, mode: 0o700 });
        await chmod(dirname(options.socket), 0o700);
        await rm(options.socket, { force: true });
      }
      server = createServer((socket) => joined(socket, identity));
      await new Promise<void>((resolve, reject) => {
        server?.once("error", reject);
        server?.listen(options.socket, resolve);
      });
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
      server = undefined;
    },
  };
}

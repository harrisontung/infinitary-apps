import {
  ANSWER_SEALED,
  FILE_BYTES,
  type FromExtension,
  type TabEnd,
  TOO_LARGE,
  type ToExtension,
} from "@shared/ownChrome/wire";
import { answerWhole, RETURN_POLICY } from "../main/host/chrome/answerWhole";
import type { ChromeApi } from "./chromeApi";
import { heard, isSignInHeader, passes, written } from "./fence";

/**
 * The tabs this extension opened, and the only ones it reaches
 * (docs/task-browser.md, "The person's own Chrome"). Chrome's debugger would
 * attach to any tab, so every command, event and close is looked up here
 * first: a tab is on the list from the moment it is made until it goes, and
 * no tab gets on it another way. A tab Chrome says another opened is no
 * exception: Chrome names the one in front, whoever opened it, so it may be
 * the person's own new tab. What keeps a page from opening one is its seal
 * and its guard.
 */

/**
 * A page shown in the person's Chrome may open no window and save no
 * download by itself: a window would be on its way to its site before
 * anything could hold it. Everything else a page does stays allowed.
 */
export const SEAL = `sandbox ${[
  "allow-forms",
  "allow-modals",
  "allow-orientation-lock",
  "allow-pointer-lock",
  "allow-presentation",
  "allow-same-origin",
  "allow-scripts",
  "allow-storage-access-by-user-activation",
  "allow-top-navigation",
].join(" ")}`;

/** A page's own frames and workers. A service or shared worker may serve the person's other tabs, so none is attached. */
const OWN_KINDS = [{ type: "iframe" }, { type: "worker" }];

/** Chrome's debugging protocol, as `chrome.debugger.attach` names it. */
const PROTOCOL = "1.3";
const GROUP_COLOR = "purple"; // i18n-exempt: Chrome's own name for a color, never shown

type Paused = Record<string, unknown>;
type Tab = {
  /** The sessions of the page's frames and workers, which Chrome told of itself. */
  sessions: Set<string>;
  /** Each request the tab holds, as Chrome told it, by its session and id. */
  paused: Map<string, Paused>;
};

const heldKey = (session: string | undefined, requestId: unknown): string =>
  `${session ?? ""} ${String(requestId)}`;

export class OwnTabs {
  private readonly tabs = new Map<number, Tab>();
  private readonly groups = new Map<string, number>();
  /** How many times the app went: a tab still opening for one that did closes too. */
  private gone = 0;

  constructor(
    private readonly chrome: ChromeApi,
    private readonly version: string,
    private readonly tell: (message: FromExtension) => void,
  ) {
    chrome.debugger.onEvent.addListener((source, method, params) =>
      this.event(source, method, params ?? {}),
    );
    chrome.debugger.onDetach.addListener(({ tabId, sessionId }, reason) => {
      if (sessionId === undefined && tabId !== undefined)
        this.ended(tabId, reason === "canceled_by_user" ? "cancelled" : "lost");
    });
    // Closing a window, or quitting Chrome, says nothing of the task whose tab was in it.
    chrome.tabs.onRemoved.addListener((tab, { isWindowClosing }) =>
      this.ended(tab, isWindowClosing ? "lost" : "closed"),
    );
  }

  async answer(asked: ToExtension): Promise<unknown> {
    if (asked.do === "open") {
      return { tab: await this.open(asked.task, asked.title), version: this.version };
    }
    const tab = this.tabs.get(asked.tab);
    if (!tab) throw new Error("not a tab of Infinitary's");
    if (asked.do === "command") {
      return this.command(asked.tab, tab, asked.session, asked.method, asked.params);
    }
    if (asked.do === "close") return this.close(asked.tab);
    const shown = await this.chrome.tabs.update(asked.tab, { active: true });
    if (shown) await this.chrome.windows.update(shown.windowId, { focused: true });
    return {};
  }

  /** The app is gone: nothing of a task's stays open, and nothing stays attached. */
  async closeAll(): Promise<void> {
    this.gone += 1;
    await Promise.all([...this.tabs.keys()].map((tab) => this.close(tab)));
    this.groups.clear();
  }

  private async open(task: string, title: string): Promise<number> {
    const app = this.gone;
    const window = await this.chrome.windows
      .getLastFocused({ windowTypes: ["normal"] })
      .catch(() => undefined);
    if (window?.id === undefined || window.incognito) throw new Error("no-window");
    const made = await this.chrome.tabs.create({
      windowId: window.id,
      url: "about:blank",
      active: false,
    });
    if (made.id === undefined) throw new Error("no-tab");
    this.tabs.set(made.id, { sessions: new Set(), paused: new Map() });
    try {
      await this.group(made.id, task, title, window.id);
      await this.chrome.debugger.attach({ tabId: made.id }, PROTOCOL);
      if (app !== this.gone || !this.tabs.has(made.id)) throw new Error("no-tab");
    } catch (error) {
      await this.close(made.id);
      throw error;
    }
    return made.id;
  }

  /** Into the task's group, or a new one where the person closed or never had it. */
  private async group(tab: number, task: string, title: string, windowId: number): Promise<void> {
    const { tabs, tabGroups } = this.chrome;
    const known = this.groups.get(task);
    const group =
      (known !== undefined &&
        (await tabs.group({ tabIds: tab, groupId: known }).catch(() => undefined))) ||
      (await tabs.group({ tabIds: tab, createProperties: { windowId } }));
    this.groups.set(task, group);
    await tabGroups.update(group, { title, color: GROUP_COLOR });
  }

  private async close(id: number): Promise<unknown> {
    // Off the list first, so nothing of its end is told as the person's.
    this.tabs.delete(id);
    await this.chrome.debugger.detach({ tabId: id }).catch(() => undefined);
    await this.chrome.tabs.remove(id).catch(() => undefined);
    return {};
  }

  private async command(
    id: number,
    tab: Tab,
    session: string | undefined,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    if (session !== undefined && !tab.sessions.has(session)) throw new Error("no such page");
    if (!passes(method, params)) throw new Error(`${method} is not on the list`);
    const send = (name: string, fields: Record<string, unknown>): Promise<unknown> =>
      this.chrome.debugger.sendCommand(
        { tabId: id, ...(session === undefined ? {} : { sessionId: session }) },
        name,
        fields,
      );
    const key = heldKey(session, params.requestId);
    const held = tab.paused.get(key);
    if (method === ANSWER_SEALED) {
      if (held?.responseStatusCode === undefined) throw new Error("no such answer");
      const body = (await send("Fetch.getResponseBody", { requestId: params.requestId })) as {
        body: string;
        base64Encoded: boolean;
      };
      tab.paused.delete(key);
      return send(
        "Fetch.fulfillRequest",
        answerWhole(held, body, [SEAL, ...(params.returned === true ? [RETURN_POLICY] : [])]),
      );
    }
    if (method === "Target.setAutoAttach") return send(method, { ...params, filter: OWN_KINDS });
    if (method === "Fetch.continueRequest" || method === "Fetch.failRequest") {
      tab.paused.delete(key);
      if (params.headers !== undefined) {
        return send(method, { ...params, headers: this.withSignIn(held, params.headers) });
      }
    }
    const answer = await send(method, written(params));
    if (method !== "Fetch.getResponseBody") return answer;
    // Written as text, four characters to three bytes.
    if ((answer as { body: string }).body.length > (FILE_BYTES * 4) / 3) throw new Error(TOO_LARGE);
    return answer;
  }

  /** Headers the app named, with the request's own sign-in, which the app never saw, put back. */
  private withSignIn(held: Paused | undefined, named: unknown): unknown {
    const sent = (held?.request as { headers?: Record<string, string> } | undefined)?.headers ?? {};
    const signIn = Object.entries(sent)
      .filter(([name]) => isSignInHeader(name))
      .map(([name, value]) => ({ name, value }));
    const rest = (named as { name: string; value: string }[]).filter(
      ({ name }) => !isSignInHeader(name),
    );
    return [...rest, ...signIn];
  }

  private event(
    source: { tabId?: number; sessionId?: string },
    method: string,
    params: Record<string, unknown>,
  ): void {
    const tab = source.tabId === undefined ? undefined : this.tabs.get(source.tabId);
    if (!tab || source.tabId === undefined) return;
    if (source.sessionId !== undefined && !tab.sessions.has(source.sessionId)) return;
    if (method === "Target.attachedToTarget") tab.sessions.add(String(params.sessionId));
    if (method === "Fetch.requestPaused") {
      tab.paused.set(heldKey(source.sessionId, params.requestId), params);
    }
    const told = heard(method, params);
    if (told) {
      this.tell({
        tab: source.tabId,
        ...(source.sessionId === undefined ? {} : { session: source.sessionId }),
        event: method,
        params: told,
      });
    }
    if (method === "Target.detachedFromTarget") {
      const gone = String(params.sessionId);
      tab.sessions.delete(gone);
      for (const key of tab.paused.keys()) if (key.startsWith(`${gone} `)) tab.paused.delete(key);
    }
  }

  private ended(id: number, end: TabEnd): void {
    if (this.tabs.delete(id)) this.tell({ tab: id, ended: end });
  }
}

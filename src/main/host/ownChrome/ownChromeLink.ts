import type { Channel } from "@shared/ownChrome/channel";
import type { FromExtension, TabEnd, ToExtension } from "@shared/ownChrome/wire";

/**
 * One open way to the extension in the person's own Chrome: each ask has one
 * answer, and each tab's events go to the one page that drives it. A frame
 * that goes takes its unanswered commands with it, as on a pipe to a Chrome
 * of the app's own (`../chrome/cdpPipe.ts`).
 */

type Ask = ToExtension extends infer Each
  ? Each extends unknown
    ? Omit<Each, "id">
    : never
  : never;

export type TabListener = {
  event: (method: string, params: Record<string, unknown>, session: string | undefined) => void;
  ended: (end: TabEnd) => void;
  pressed: () => void;
};

type Waiting = {
  tab?: number;
  session?: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

export class OwnChromeLink {
  private nextId = 0;
  private readonly waiting = new Map<number, Waiting>();
  private readonly tabs = new Map<number, TabListener>();
  /** Each frame's or worker's session, and the one it is under, by tab. */
  private readonly parents = new Map<string, { tab: number; under: string | undefined }>();
  private closed = false;
  /** The version of the Chrome at the far end, once it said so. */
  version: string | undefined;

  constructor(
    private readonly channel: Pick<Channel, "send">,
    private readonly onVersion: () => void = () => undefined,
  ) {}

  ask<T>(asked: Ask): Promise<T> {
    if (this.closed) return Promise.reject(new Error("Chrome is gone"));
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, {
        ...("tab" in asked ? { tab: asked.tab } : {}),
        ...("session" in asked && asked.session !== undefined ? { session: asked.session } : {}),
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      this.channel.send({ ...asked, id });
    });
  }

  listen(tab: number, listener: TabListener): void {
    this.tabs.set(tab, listener);
  }

  /** A tab the app closed: nothing more of it is heard. */
  forget(tab: number): void {
    this.tabs.delete(tab);
    this.hold(tab);
  }

  /** A tab the person has for now: what was asked of it is over, and only its end or its button is heard. */
  hold(tab: number): void {
    this.drop((each) => each.tab === tab);
    for (const [session, at] of this.parents) if (at.tab === tab) this.parents.delete(session);
  }

  receive(message: FromExtension): void {
    if ("id" in message) {
      const wait = this.waiting.get(message.id);
      this.waiting.delete(message.id);
      if ("error" in message) wait?.reject(new Error(message.error));
      else wait?.resolve(message.ok);
      return;
    }
    if ("version" in message) {
      this.version = message.version;
      this.onVersion();
      return;
    }
    const listener = this.tabs.get(message.tab);
    if (!listener) return;
    if ("pressed" in message) {
      listener.pressed();
      return;
    }
    if ("ended" in message) {
      this.forget(message.tab);
      listener.ended(message.ended);
      return;
    }
    if (message.event === "Target.attachedToTarget") {
      this.parents.set(String(message.params.sessionId), {
        tab: message.tab,
        under: message.session,
      });
    }
    listener.event(message.event, message.params, message.session);
    if (message.event === "Target.detachedFromTarget") this.left(String(message.params.sessionId));
  }

  /** The relay went, with Chrome, its extension or the app: every tab of a task is gone with it. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    const listeners = [...this.tabs.values()];
    this.tabs.clear();
    this.drop(() => true);
    for (const listener of listeners) listener.ended("lost");
  }

  private left(session: string): void {
    const gone = new Set([session]);
    // A set's walk reaches what is added to it on the way, so this finds every depth.
    for (const each of gone) {
      for (const [child, { under }] of this.parents) if (under === each) gone.add(child);
      this.parents.delete(each);
    }
    this.drop((each) => each.session !== undefined && gone.has(each.session));
  }

  private drop(which: (waiting: Waiting) => boolean): void {
    for (const [id, wait] of this.waiting) {
      if (!which(wait)) continue;
      this.waiting.delete(id);
      wait.reject(new Error("the page or frame it was sent to is gone"));
    }
  }
}

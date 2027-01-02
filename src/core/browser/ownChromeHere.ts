import { readFile } from "node:fs/promises";
import { usedOn } from "@shared/accountUseOn";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  ASKS_FIRST_MAX,
  askFirstSite,
  type OwnChromeChange,
  type OwnChromeChanged,
  type OwnChromeView,
  ownChromeSettingSchema,
} from "@shared/ownChrome/setting";
import { z } from "zod";
import { writePrivate } from "../devices/identity";
import { type HostOwnChrome, HostOwnChromeRefused } from "../host";
import type { OwnChromeChoice } from "./ownChrome";
import type { TaskBrowsers } from "./taskBrowsers";

/**
 * What the person chose about their own Chrome on this computer
 * (docs/task-browser.md, "The person's own Chrome"), and the one owner of it:
 * the home and each computer that runs work keep one of their own, in one
 * file, and nothing of it crosses between them. It makes and ends the way to
 * the extension as the switch and the organization's policy say, and answers
 * the task browsers' questions as each page is decided.
 */

const recordSchema = ownChromeSettingSchema.extend({
  version: z.literal(1),
  /** The Chrome profiles the person added the extension to, each by the key its extension proves itself with. */
  profiles: z.array(
    z.object({
      id: z.number().int().positive(),
      key: z.string(),
      name: z.string().optional(),
    }),
  ),
  /** The one of them tasks use. */
  used: z.number().int().positive().optional(),
  /** The person pressed Add to Chrome, and no extension joined since: the next to prove itself does. */
  adding: z.literal(true).optional(),
  /** The tasks the person stopped there, until their yes on the task's card or its close. */
  stopped: z.array(z.string()),
  /** The ask-first sites each task has the person's yes for. */
  allowed: z.record(z.string(), z.array(z.string())),
  /** A computer that runs work keeps what its home's organization last said. */
  homeOff: z.literal(true).optional(),
  /** The switch went off with Chrome closed, so the extension is still in it. */
  left: z.literal(true).optional(),
});
type OwnChromeRecord = z.infer<typeof recordSchema>;

const FRESH: OwnChromeRecord = {
  version: 1,
  on: false,
  useOn: null,
  tabs: "group",
  asksFirst: [],
  profiles: [],
  stopped: [],
  allowed: {},
};

/** A task's tab group, by its key and its short name. */
export function ownChromeTitle(
  task: { key?: string | null; shortTitle?: string | null; title?: string } | undefined,
): string {
  // i18n-exempt: the product's own name, for a task with neither.
  return [task?.key, task?.shortTitle || task?.title].filter(Boolean).join(" · ") || "Infinitary";
}

export type OwnChromeHereOptions = {
  file: string;
  own: HostOwnChrome;
  /** This computer's own managed policy turns it off (docs/managed-policy.md). */
  off: () => boolean;
  /** The task's project, for Use on: null for one tied to none. */
  project: (taskId: string) => string | null;
  /** What the task's tab group is called. */
  title: (taskId: string) => string;
  browsers: () => TaskBrowsers;
  log?: (line: string) => void;
  /** Stands in for `KEY_LOOK_MS` in a test. */
  keyLookMs?: number;
};

/** How often a secret store that held back the app's key is asked again, which asks the person nothing. */
const KEY_LOOK_MS = 30_000;

const keyless = (error: unknown) => error instanceof HostOwnChromeRefused && error.gap === "no-key";

export class OwnChromeHere {
  private held: OwnChromeRecord | undefined;
  /** The way being made or ended, one at a time, so the last thing asked is how it stays. */
  private way: Promise<unknown> = Promise.resolve();
  private keyLook: NodeJS.Timeout | undefined;

  /** The record as it was left; until it is read, no task uses the person's Chrome. */
  private readonly read: Promise<void>;

  constructor(private readonly options: OwnChromeHereOptions) {
    this.read = this.load();
  }

  /** An unreadable record is as none was: off. */
  private async load(): Promise<void> {
    const kept = await readFile(this.options.file, "utf8")
      .then((text) => recordSchema.safeParse(JSON.parse(text)))
      .catch(() => undefined);
    this.held = kept?.success ? kept.data : FRESH;
  }

  private get record(): OwnChromeRecord {
    return this.held ?? FRESH;
  }

  /** Kept on disk before it counts, so no restart brings back what the person took away. */
  private save(next: Partial<OwnChromeRecord>): void {
    const record = { ...this.record, ...next };
    writePrivate(this.options.file, `${JSON.stringify(record)}\n`);
    this.held = record;
  }

  private off(): boolean {
    return this.options.off() || this.record.homeOff === true;
  }

  /** What the task browsers ask as they decide each page and request (`./ownChrome.ts`). */
  readonly choice: OwnChromeChoice = {
    uses: (taskId) =>
      this.record.on &&
      this.record.used !== undefined &&
      !this.off() &&
      usedOn(this.record.useOn ?? undefined, this.options.project(taskId)),
    profile: () => this.record.used,
    asksFirst: () => this.record.asksFirst,
    allowed: (taskId, site) => this.record.allowed[taskId]?.includes(site) === true,
    title: (taskId) => this.options.title(taskId),
    ownWindow: () => this.record.tabs === "window",
    stopped: (taskId) => this.record.stopped.includes(taskId),
    stop: (taskId) => {
      if (!this.record.stopped.includes(taskId))
        this.save({ stopped: [...this.record.stopped, taskId] });
    },
    allow: (taskId, sites) => {
      const had = this.record.allowed[taskId] ?? [];
      this.save({
        stopped: this.record.stopped.filter((each) => each !== taskId),
        ...(sites.length > 0
          ? { allowed: { ...this.record.allowed, [taskId]: [...new Set([...had, ...sites])] } }
          : {}),
      });
    },
    refuse: (taskId, sites, stopped) => {
      const { [taskId]: had = [], ...others } = this.record.allowed;
      const left = had.filter((site) => !sites.includes(site));
      this.save({
        allowed: left.length > 0 ? { ...others, [taskId]: left } : others,
        ...(stopped ? { stopped: [...new Set([...this.record.stopped, taskId])] } : {}),
      });
    },
    forget: (taskId) => {
      const { [taskId]: had, ...allowed } = this.record.allowed;
      if (had || this.record.stopped.includes(taskId))
        this.save({ allowed, stopped: this.record.stopped.filter((each) => each !== taskId) });
    },
  };

  async view(): Promise<OwnChromeView> {
    await this.read;
    const { on, useOn, tabs, asksFirst, profiles, used, adding, left } = this.record;
    const { own } = this.options;
    const organization = this.off();
    const cannot = own.way?.cannot();
    const link = on && !organization && !cannot ? await this.link() : undefined;
    const version = link === "connected" ? own.version?.() : undefined;
    return {
      on,
      useOn,
      tabs,
      asksFirst,
      ...(link ? { link } : {}),
      ...(on && profiles.length > 0
        ? {
            profiles: profiles.map(({ id, key, name }) => ({
              id,
              ...(name ? { name } : {}),
              on: id === used,
              open: this.joined().includes(key),
            })),
          }
        : {}),
      ...(on && adding ? { adding } : {}),
      ...(version ? { version } : {}),
      ...(organization ? { organization: true as const } : {}),
      ...(cannot ? { cannot } : {}),
      ...(own.way?.keyOpen ? { keyOpen: true as const } : {}),
      ...(left && !on ? { left } : {}),
    };
  }

  private joined(): readonly string[] {
    return this.options.own.joined?.() ?? [];
  }

  private async link(): Promise<OwnChromeView["link"]> {
    const { own } = this.options;
    const { used, adding } = this.record;
    if (used === undefined && !adding) return "no-profile";
    const gap = own.ready() ? undefined : await own.gap();
    // The last two are of one tab's opening, which Settings does not show.
    if (gap === undefined || gap === "no-window" || gap === "no-tab") return "connected";
    if (used === undefined) return gap === "closed" || gap === "no-extension" ? "waiting" : gap;
    return gap !== "closed" && this.joined().length > 0 ? "other-profile" : gap;
  }

  /** The person's press in Settings, or why nothing changed. */
  async change(asked: OwnChromeChange): Promise<OwnChromeChanged> {
    await this.read;
    const refused = await this.apply(asked);
    if (refused !== undefined) return { ok: false, text: refused };
    this.options.browsers().ownChromeHeard();
    return { ok: true, view: await this.view() };
  }

  private async apply(asked: OwnChromeChange): Promise<string | undefined> {
    const { browsers, own } = this.options;
    switch (asked.kind) {
      case "on":
        return this.turnOn();
      case "off": {
        // Off on disk first: nothing that follows can leave a task there.
        const { profiles } = this.record;
        const open = this.joined();
        this.save({ on: false, profiles: [], used: undefined, adding: undefined });
        browsers().ownChromeOff();
        const removed = await this.end(true);
        if (profiles.some(({ key }) => !removed || !open.includes(key))) this.save({ left: true });
        return undefined;
      }
      case "add-profile":
        if (!this.record.on || this.off()) return m.settingsOwnChromeFailed();
        this.save({ adding: true });
        return own.way?.showStore().then(
          () => undefined,
          () => m.settingsOwnChromeFailed(),
        );
      case "use-profile": {
        const { profiles, used } = this.record;
        if (!profiles.some(({ id }) => id === asked.id) || (used === asked.id) === asked.on)
          return undefined;
        this.save({ used: asked.on ? asked.id : undefined });
        // The one tasks were in is off: a switch, so each of them stops as with the whole setting.
        browsers().ownChromeOff();
        return undefined;
      }
      case "name-profile": {
        const name = asked.name.trim();
        this.save({
          profiles: this.record.profiles.map(({ name: had, ...each }) => {
            const now = each.id === asked.id ? name : had;
            return { ...each, ...(now ? { name: now } : {}) };
          }),
        });
        return undefined;
      }
      case "remove-profile": {
        const { profiles, used } = this.record;
        const gone = profiles.find(({ id }) => id === asked.id);
        if (!gone) return undefined;
        this.save({
          profiles: profiles.filter((each) => each !== gone),
          ...(used === gone.id ? { used: undefined } : {}),
        });
        if (used === gone.id) browsers().ownChromeOff();
        await own.way?.remove(gone.key);
        return undefined;
      }
      case "use-on":
        this.save({ useOn: asked.projects && [...new Set(asked.projects)] });
        break;
      case "tabs":
        this.save({ tabs: asked.tabs });
        return undefined;
      case "ask-first": {
        const read = askFirstSite(asked.site);
        if (!read.ok) return read.text;
        const others = this.record.asksFirst.filter((site) => site !== read.site);
        if (asked.ask && others.length >= ASKS_FIRST_MAX)
          return m.settingsOwnChromeSitesFull({ number: formatNumber(ASKS_FIRST_MAX) });
        // A task's own yes stands until it closes: the list is about what comes after.
        this.save({ asksFirst: asked.ask ? [...others, read.site].sort() : others });
        break;
      }
    }
    if (own.ready()) await browsers().ownChromeChanged();
    return undefined;
  }

  private async turnOn(): Promise<string | undefined> {
    const { own } = this.options;
    if (this.off()) return m.settingsOwnChromeOrganization();
    const cannot = own.way?.cannot();
    if (cannot === "no-chrome") return m.settingsOwnChromeNoChrome();
    if (cannot === "not-listed") return m.settingsOwnChromeNotListed();
    const { profiles, used } = this.record;
    // One added now is a new one, which proves itself with a key of its own, in place of one that does not answer.
    this.save({
      on: true,
      left: undefined,
      ...(own.ready()
        ? {}
        : { profiles: profiles.filter(({ id }) => id !== used), used: undefined, adding: true }),
    });
    try {
      await this.start();
      if (!own.ready()) await own.way?.showStore();
    } catch (error) {
      // i18n-exempt: a log line
      this.options.log?.(`the way to the person's Chrome did not open: ${String(error)}`);
      this.save({ on: false, profiles: [], used: undefined, adding: undefined });
      await this.end(false);
      return keyless(error) ? m.settingsOwnChromeNoKey() : m.settingsOwnChromeFailed();
    }
    return undefined;
  }

  /**
   * Whether the extension that proved itself is the person's: the first since
   * they pressed Add to Chrome, or one that joined so before. Tasks use it
   * where they use no other: one that joins beside it waits for its switch.
   */
  private trusts(key: string): boolean {
    const { on, adding, profiles, used } = this.record;
    if (!on || this.off()) return false;
    if (profiles.some((each) => each.key === key)) return true;
    if (!adding) return false;
    const id = Math.max(0, ...profiles.map((each) => each.id)) + 1;
    this.save({ profiles: [...profiles, { id, key }], used: used ?? id, adding: undefined });
    return true;
  }

  private uses(key: string): boolean {
    const { profiles, used } = this.record;
    return used !== undefined && profiles.some((each) => each.id === used && each.key === key);
  }

  private start(): Promise<void> {
    return this.next(async () => {
      if (!this.record.on || this.off()) return;
      await this.options.own.way?.start({
        fresh: this.record.profiles.length === 0,
        trusts: (key) => this.trusts(key),
        uses: (key) => this.uses(key),
        onChange: () => this.options.browsers().ownChromeHeard(),
        onRemoved: (tasks) => this.options.browsers().ownChromeRemoved(tasks),
      });
    });
  }

  /** Whether the extension was there to take itself out. */
  private end(remove: boolean): Promise<boolean> {
    return this.next(async () => (await this.options.own.way?.stop({ remove })) === true);
  }

  private next<T>(run: () => Promise<T>): Promise<T> {
    const after = this.way.then(run);
    this.way = after.catch(() => undefined);
    return after;
  }

  /** As the app starts: the way is made again where the person had it on. */
  async open(): Promise<void> {
    await this.read;
    if (!this.record.on || this.options.own.way?.cannot()) return;
    await this.start().catch((error: unknown) => {
      // i18n-exempt: a log line
      this.options.log?.(`the way to the person's Chrome did not open: ${String(error)}`);
      if (!keyless(error)) return;
      clearTimeout(this.keyLook);
      this.keyLook = setTimeout(() => void this.open(), this.options.keyLookMs ?? KEY_LOOK_MS);
      this.keyLook.unref();
    });
  }

  /** What the home's organization says, kept here while the home is out of reach. */
  async homeSaid(off: boolean): Promise<void> {
    await this.read;
    if (off === (this.record.homeOff === true)) return;
    this.save({ homeOff: off ? true : undefined });
    await this.policyChanged();
  }

  /**
   * The organization's policy changed: off beats everything, so each task
   * leaves the person's Chrome at once. The extension stays, which only the
   * person's own switch takes out.
   */
  async policyChanged(): Promise<void> {
    await this.read;
    if (!this.record.on) return;
    if (this.off()) {
      await this.options.browsers().ownChromeChanged();
      await this.end(false);
    } else await this.open();
    this.options.browsers().ownChromeHeard();
  }

  /** The app quits: the extension closes every tab a task has there. */
  close(): void {
    clearTimeout(this.keyLook);
    void this.end(false).catch(() => undefined);
  }
}

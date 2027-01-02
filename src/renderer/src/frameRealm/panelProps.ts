import type {
  PanelAsks,
  PanelAskVia,
  PanelCards,
  PanelIntegrationAnswer,
  PanelIntegrationEventItem,
  PanelIntegrations,
  PanelKeys,
  PanelMoveResult,
  PanelOpenCard,
  PanelPoint,
  PanelProps,
  PanelRail,
  PanelReads,
  PanelSettingChanges,
  PanelStore,
  PanelTasks,
  PanelView,
  SqlAnswer,
  StoreEntry,
  StoreValue,
} from "@shared/personal/contracts";
import {
  type PanelEventEntry,
  panelEventKey,
  pointNeedsBoardMessage,
  undeclaredReadMessage,
  undeclaredViewsMessage,
} from "@shared/personal/manifest";
import type { FrameBridgeApi } from "@shared/plugins/bridge";
import {
  PANEL_FILES_SHOW_ACTION,
  PANEL_INTEGRATIONS_ACTION,
  PANEL_SERVER_ACTION,
  type PanelFrameConfig,
} from "@shared/plugins/frameDocument";
import { KEY_COMMAND_ATTRIBUTE } from "../app/keyClick";
import type { RestOn } from "./rowRest";

/**
 * `PanelProps` in the frame realm (one plugin vehicle, Phase A item 4): the
 * same contract a panel gets in the app's own window, built over the bridge
 * instead of the app's IPC, so a panel written once runs in either realm.
 *
 * - `reads.subscribe(name, cb)` is `bridge.subscribe(name, {}, cb)`, and
 *   `reads.subscribe("sql", query, cb)` is `bridge.subscribe("sql", query, cb)`:
 *   the host executes both and checks each against the mount's grant. An
 *   undeclared name throws here too, with the app window's wording, so the
 *   mistake shows at the call rather than as a quiet refusal.
 * - `store` is the bridge's `store` verb, whose slice the HOST binds to the
 *   mount - the panel names a key, never whose slice.
 * - `invoke` asks the host's `server.invoke` action for a panel with
 *   background work of its own (`config.server`, the captain's own panels):
 *   the host runs it there, in the panel's own process, and answers what it
 *   returned or why it failed. Any other panel's `invoke` rejects (A1a, no
 *   installed `server.ts`).
 * - `cards` puts up, closes and lists the panel's cards on the stack
 *   (docs/ui-plugins.md, "A panel's cards") through the card actions every
 *   panel's mount declares; the host answers `cards.emit` with the card's id.
 * - `asks` hears the presses of its header buttons, and how each came, and
 *   F6's asks for focus, which the host pushes as view state; a count a
 *   document was born with is an earlier ask, never a new one.
 * - `point` and `tasks` are actions the host declared from what the panel
 *   asked for; the host checks each again, and answers whether it happened.
 *   `view`, whether the panel is collapsed and the keys its commands have
 *   now ride view state (`frameView`, `frameRail`, `frameKeys`), so the
 *   runtime hands them in on every render.
 * - `files.show` asks the host's `files.show` action for a panel with
 *   background work of its own, which opens the app's viewer only while
 *   the frame holds the window's focus and answers whether it did; the
 *   frame itself never loads the file. Any other panel's `show` rejects.
 * - `integrations` asks the host's `integrations` action, which the core
 *   answers over what the panel's own manifest names (docs/integrations.md,
 *   "Panels"); `on` reads the store key the app writes each event's arrivals
 *   to, so the drawing hears what its background code hears.
 */
export function framePanelProps(
  config: PanelFrameConfig,
  bridge: FrameBridgeApi,
  warn: (...args: unknown[]) => void = (...args) => console.warn(...args),
  /** Hears which task `peekTask` names (`followRowRest`). */
  restOn: RestOn = () => {},
): Omit<PanelProps, "theme" | "card" | "view" | "keys" | "rail"> {
  return {
    id: config.id,
    store: frameStore(bridge),
    invoke: config.server
      ? async <T>(action: string, input?: unknown): Promise<T> =>
          (await bridge.action(
            PANEL_SERVER_ACTION,
            input === undefined ? { action } : { action, input },
          )) as T
      : async () => {
          throw new Error(`"${config.id}" has no server.ts`);
        },
    reads: frameReads(config, bridge, warn),
    files: {
      show: config.server
        ? async (id: string) =>
            (await bridge.action(PANEL_FILES_SHOW_ACTION, { id: String(id) })) === true
        : async () => {
            throw new Error(`"${config.id}" has no server.ts, so it keeps no file to show`);
          },
    },
    cards: frameCards(bridge),
    asks: frameAsks(bridge),
    point: framePoint(config, bridge, warn, restOn),
    integrations: frameIntegrations(bridge, warn),
    ...(config.moves ? { tasks: frameTasks(bridge) } : {}),
    ...(config.settings ? { settings: frameSettings(bridge) } : {}),
  };
}

/** A panel's integrations over the bridge, and its events through the store keys the app writes them to. */
function frameIntegrations(
  bridge: FrameBridgeApi,
  warn: (...args: unknown[]) => void,
): PanelIntegrations {
  const ask = (request: Record<string, unknown>) =>
    bridge.action(PANEL_INTEGRATIONS_ACTION, request);
  return {
    list: () =>
      ask({ op: "list" }).then((rows) =>
        Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [],
      ),
    show: (name) =>
      ask({ op: "show", name }) as Promise<Record<string, unknown> | PanelIntegrationAnswer>,
    call: (name, action, input) =>
      ask({
        op: "call",
        name,
        action,
        ...(input === undefined ? {} : { input }),
      }) as Promise<PanelIntegrationAnswer>,
    on: (name, event, listener) => {
      const key = panelEventKey(name, event);
      let seenAt: number | null = null;
      const hear = (first: boolean) => {
        bridge
          .store({ op: "get", key })
          .then((answer) => {
            const entry = answer.value as PanelEventEntry | undefined;
            if (!entry || typeof entry.at !== "number") return;
            // What was there before the panel listened is not news to it.
            if (first || entry.at === seenAt) {
              seenAt = entry.at;
              return;
            }
            seenAt = entry.at;
            listener(entry.items as PanelIntegrationEventItem[]);
          })
          .catch((error: unknown) => warn(`integrations.on "${name}" ${event}:`, error));
      };
      hear(true);
      return bridge.onStore((changed) => {
        if (changed === key) hear(false);
      });
    },
  };
}

/** Pointing over the bridge; a panel that does not read the board throws at the call, as in the window. */
function framePoint(
  config: PanelFrameConfig,
  bridge: FrameBridgeApi,
  warn: (...args: unknown[]) => void,
  restOn: RestOn,
): PanelPoint {
  const reads = config.reads.includes("tasks.board");
  const need = (call: string) => {
    if (!reads) throw new Error(pointNeedsBoardMessage(call));
  };
  const answer = (id: string, value: unknown) =>
    bridge.action(id, value).then((happened) => happened === true);
  return {
    openTask: async (taskId) => {
      need("openTask");
      return answer("point.openTask", { taskId });
    },
    openRecord: async (taskId) => {
      need("openRecord");
      return answer("point.openRecord", { taskId });
    },
    peekLine: (peek) => {
      if (!config.reads.includes("feed.recent"))
        throw new Error('point.peekLine: name "feed.recent" in manifest.json "reads".');
      bridge
        .action("point.peekLine", peek)
        .catch((error: unknown) => warn("point.peekLine:", error));
    },
    peekTask: (peek) => {
      need("peekTask");
      bridge
        .action("point.peekTask", peek)
        .catch((error: unknown) => warn("point.peekTask:", error));
      // A press on a key's part opens a project or the task's record, never its put-aside card.
      if (peek && peek.part === undefined) restOn(peek.taskId, peek.box);
      else restOn(null, peek?.box);
    },
    showCard: async (cardId) => {
      need("showCard");
      return answer("point.showCard", { cardId });
    },
    aim: async (taskId) => {
      need("aim");
      if (config.card === undefined) throw new Error("point.aim: only a card view aims the turn");
      return answer("point.aim", { taskId });
    },
    // Any panel may start the captain's next message: it names nothing of the app's.
    draft: async (text) => answer("point.draft", { text }),
    // And open a Settings section, handing it an item to show.
    openSettings: async (section, item) =>
      answer("point.openSettings", { section, ...(item === undefined ? {} : { item }) }),
    focusProject: async (projectId) => {
      need("focusProject");
      return answer("point.focusProject", { projectId });
    },
  };
}

/** Moves over the bridge: the host runs each through the task record's own path, or says why not. */
function frameTasks(bridge: FrameBridgeApi): PanelTasks {
  return {
    run: (taskId, move, review) =>
      bridge
        .action("tasks.run", { taskId, move, ...(review === undefined ? {} : { review }) })
        .then((result) => result as PanelMoveResult),
    pin: (taskId, pinned) =>
      bridge.action("tasks.pin", { taskId, pinned }).then((result) => result as PanelMoveResult),
  };
}

function frameSettings(bridge: FrameBridgeApi): PanelSettingChanges {
  return {
    change: (action, value) =>
      bridge
        .action("settings.change", { action, value })
        .then((result) => result as PanelMoveResult),
  };
}

/** What the captain has open, as the host last pushed it (`view`); empty before it does. */
export function frameView(state: unknown): PanelView {
  const view = (
    state as {
      view?: {
        openTaskIds?: unknown;
        shownTaskId?: unknown;
        litTaskId?: unknown;
        focusedProjectId?: unknown;
      };
    } | null
  )?.view;
  const openTaskIds = Array.isArray(view?.openTaskIds)
    ? view.openTaskIds.filter((id): id is string => typeof id === "string")
    : [];
  const shownTaskId = typeof view?.shownTaskId === "string" ? view.shownTaskId : null;
  const litTaskId = typeof view?.litTaskId === "string" ? view.litTaskId : null;
  const focusedProjectId =
    typeof view?.focusedProjectId === "string" ? view.focusedProjectId : null;
  return { openTaskIds, shownTaskId, litTaskId, focusedProjectId };
}

/**
 * The keys the panel's own commands have now, as the host last pushed them
 * (`keys`): each entry a drawn key and, where it has one, its
 * `aria-keyshortcuts`; anything else is left out. Empty before it does.
 * Each entry names its command (`data-key-command`), so the control it is
 * spread on hears a mouse click for the key reminder (`followKeyClicks`).
 */
export function frameKeys(state: unknown): PanelKeys {
  const pushed = (state as { keys?: unknown } | null)?.keys;
  if (!pushed || typeof pushed !== "object") return {};
  const keys: Record<string, PanelKeys[string]> = {};
  for (const [command, entry] of Object.entries(pushed)) {
    const drawn = (entry as { keys?: unknown } | null)?.keys;
    if (typeof drawn !== "string" || drawn === "") continue;
    const named = (entry as { "aria-keyshortcuts"?: unknown })["aria-keyshortcuts"];
    keys[command] =
      typeof named === "string"
        ? { keys: drawn, "aria-keyshortcuts": named, [KEY_COMMAND_ATTRIBUTE]: command }
        : { keys: drawn, [KEY_COMMAND_ATTRIBUTE]: command };
  }
  return keys;
}

/**
 * The panel on its rail: whether the host says it is collapsed, what it
 * kept as this page was born (`kept`), and its calls, which go to the host
 * as actions; a refusal of a call that returns nothing is logged, as a call
 * that cannot reach the host has nothing else to tell.
 */
export function frameRail(
  state: unknown,
  bridge: FrameBridgeApi,
  warn: (...args: unknown[]) => void = (...args) => console.warn(...args),
): PanelRail {
  const view = state as { collapsed?: unknown; kept?: unknown } | null;
  const collapsed = view?.collapsed === true;
  return {
    collapsed,
    kept: (view?.kept ?? null) as StoreValue,
    // The phone keeps no place and refuses the keep; a page has nothing to
    // do about that, so the refusal is logged and the keep settles.
    keep: (value) =>
      bridge.action("rail.keep", value).then(
        () => undefined,
        (error: unknown) => {
          warn("rail.keep:", error);
        },
      ),
    summarize: (parts) => {
      bridge
        .action("rail.summarize", parts)
        .catch((error: unknown) => warn("rail.summarize:", error));
    },
    show: (shown, why) => {
      bridge
        .action("rail.show", why === undefined ? shown : { shown, why })
        .catch((error: unknown) => warn("rail.show:", error));
    },
    refuse: (command, why) => {
      bridge
        .action("rail.refuse", { command, why })
        .catch((error: unknown) => warn("rail.refuse:", error));
    },
  };
}

function frameCards(bridge: FrameBridgeApi): PanelCards {
  return {
    emit: (card) => bridge.action("cards.emit", card).then((id) => String(id)),
    close: (id) => bridge.action("cards.close", { id }).then(() => undefined),
    open: () =>
      bridge
        .action("cards.open")
        .then((open) => (Array.isArray(open) ? (open as PanelOpenCard[]) : [])),
  };
}

/** The presses counted per header button in the host's view state (`asks`). */
function askCounts(state: unknown): Record<string, number> {
  const asks = (state as { asks?: unknown } | null)?.asks;
  if (!asks || typeof asks !== "object") return {};
  return Object.fromEntries(
    Object.entries(asks).filter((entry): entry is [string, number] => typeof entry[1] === "number"),
  );
}

/** How each button's latest press came (`askedBy`): its own click, or a key. */
function askVia(state: unknown, button: string): PanelAskVia {
  const by = (state as { askedBy?: Record<string, unknown> } | null)?.askedBy;
  return by?.[button] === "click" ? "click" : "key";
}

/** The letters the window held for a button's latest press while this page was being born. */
function typedAheadOf(state: unknown, button: string): string {
  const typed = (state as { typedAhead?: Record<string, unknown> } | null)?.typedAhead?.[button];
  return typeof typed === "string" ? typed : "";
}

/** How long typed-ahead letters wait for the ask to put focus in a field. */
export const TYPE_AHEAD_FOCUS_MS = 2_000;

const typable = (element: Element | null): element is HTMLInputElement | HTMLTextAreaElement =>
  element instanceof HTMLTextAreaElement ||
  (element instanceof HTMLInputElement &&
    ["text", "search", "url", "email", "tel", "password", ""].includes(element.type));

const plainLetter = (event: KeyboardEvent): boolean =>
  !event.metaKey &&
  !event.ctrlKey &&
  !event.altKey &&
  !event.isComposing &&
  [...event.key].length === 1;

/** How recent a letter typed into the page must be to follow the window's held ones. */
export const STRAY_LETTER_MS = 1_000;

/**
 * Letters typed into this page while no field holds focus, with when. The
 * window stops holding letters when it gives the frame focus, a moment
 * before the ask reaches the page and the page focuses its field, and the
 * page may still be loading its module then; a letter typed in that moment
 * lands here, and `typeAhead` puts the recent ones after the window's.
 * Started as the page boots (`bootPanel`), before its module loads.
 */
const strays = new WeakMap<Document, { key: string; at: number }[]>();

export function noteStrayLetters(doc: Document = document): () => void {
  const letters: { key: string; at: number }[] = [];
  strays.set(doc, letters);
  const key = (event: KeyboardEvent) => {
    if (!plainLetter(event) || typable(doc.activeElement)) return;
    letters.push({ key: event.key, at: Date.now() });
    if (letters.length > 64) letters.shift();
  };
  doc.addEventListener("keydown", key, true);
  return () => {
    doc.removeEventListener("keydown", key, true);
  };
}

/**
 * Types the window's held letters into the field the ask put focus in, as
 * a person's typing would: at the caret, with an input event a panel's own
 * handler hears, followed by the letters that landed in the page before
 * its field took focus. The ask's handler may focus the field only after
 * it renders, so letters typed meanwhile join them, and a field that takes
 * focus within `TYPE_AHEAD_FOCUS_MS` gets them; an ask that focuses no
 * field leaves them unused (src/renderer/src/plugins/typedAhead.ts).
 */
export function typeAhead(held: string, doc: Document = document): void {
  if (held === "") return;
  const landed = strays.get(doc) ?? [];
  const since = Date.now() - STRAY_LETTER_MS;
  let text = held + landed.flatMap((letter) => (letter.at >= since ? [letter.key] : [])).join("");
  landed.length = 0;
  const put = (field: HTMLInputElement | HTMLTextAreaElement) => {
    const at = field.selectionStart ?? field.value.length;
    field.setRangeText(text, at, field.selectionEnd ?? at, "end");
    field.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }),
    );
  };
  if (typable(doc.activeElement)) {
    put(doc.activeElement);
    return;
  }
  const focused = (event: FocusEvent) => {
    if (!typable(event.target as Element | null)) return;
    done();
    put(event.target as HTMLInputElement | HTMLTextAreaElement);
  };
  const key = (event: KeyboardEvent) => {
    if (!plainLetter(event)) return;
    text += event.key;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  // On the window, whose capture runs before the document's: a letter kept
  // here must not also be noted as landed (`noteStrayLetters`).
  const view = doc.defaultView;
  const timer = setTimeout(() => done(), TYPE_AHEAD_FOCUS_MS);
  const done = () => {
    clearTimeout(timer);
    doc.removeEventListener("focusin", focused, true);
    view?.removeEventListener("keydown", key, true);
  };
  doc.addEventListener("focusin", focused, true);
  view?.addEventListener("keydown", key, true);
}

/** F6's asks for focus, counted in the host's view state (`focus`). */
function focusCount(state: unknown): number {
  const focus = (state as { focus?: unknown } | null)?.focus;
  return typeof focus === "number" ? focus : 0;
}

function frameAsks(bridge: FrameBridgeApi): PanelAsks {
  // What this document was born with - the first state the host pushed it,
  // which the bridge keeps - and has heard since: only a count that moves
  // past it is a new ask, even one pushed before the panel's module loaded.
  const born = bridge.birthState ?? null;
  let seen: Record<string, number> | null = born === null ? null : askCounts(born);
  let seenFocus: number | null = born === null ? null : focusCount(born);
  const listeners = new Set<(button: string, via: PanelAskVia) => void>();
  const focusListeners = new Set<() => void>();
  // A press no listener was there to hear, before the panel's first render
  // subscribed, is heard by the first listener, as the window holds one for
  // a panel's first body (`onPanelAsk`).
  let unheard: { button: string; via: PanelAskVia } | null = null;
  const hear = (state: unknown) => {
    const counts = askCounts(state);
    if (seen !== null) {
      for (const [button, count] of Object.entries(counts)) {
        if (count <= (seen[button] ?? 0)) continue;
        const via = askVia(state, button);
        if (listeners.size === 0) unheard = { button, via };
        for (const listener of [...listeners]) listener(button, via);
        const typed = typedAheadOf(state, button);
        if (typed !== "") typeAhead(typed);
      }
    }
    seen = counts;
    const focus = focusCount(state);
    if (seenFocus !== null && focus > seenFocus) {
      for (const listener of [...focusListeners]) listener();
    }
    seenFocus = focus;
  };
  bridge.onState(hear);
  // What the host pushed after the birth, before this page started reading.
  if (bridge.state !== null && bridge.state !== born) hear(bridge.state);
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      const ask = unheard;
      if (ask !== null) {
        unheard = null;
        queueMicrotask(() => listener(ask.button, ask.via));
      }
      return () => {
        listeners.delete(listener);
      };
    },
    onFocus: (listener) => {
      focusListeners.add(listener);
      return () => {
        focusListeners.delete(listener);
      };
    },
  };
}

export function cardData(state: unknown): StoreValue {
  const card = (state as { card?: { data?: unknown } } | null)?.card;
  return (card?.data ?? null) as StoreValue;
}

/** How many times the card was put up, as the host last pushed it (`card.revision`). */
export function cardRevision(state: unknown): number {
  const revision = (state as { card?: { revision?: unknown } } | null)?.card?.revision;
  return typeof revision === "number" ? revision : 0;
}

export function cardKept(state: unknown): StoreValue {
  const card = (state as { card?: { kept?: unknown } } | null)?.card;
  return (card?.kept ?? null) as StoreValue;
}

/** A card's `keep`: its place goes to the host, which holds it on the card's entry. */
export function frameKeep(bridge: FrameBridgeApi): (value: StoreValue) => Promise<void> {
  return (value) => bridge.action("card.keep", value).then(() => undefined);
}

/**
 * The first view state the host pushes this document, which it pushes as
 * soon as the document is born: a card's page waits for it, so the place
 * the card kept is there at its first render.
 */
export function firstState(bridge: FrameBridgeApi): Promise<unknown> {
  if (bridge.state !== null) return Promise.resolve(bridge.state);
  return new Promise((resolve) => {
    const off = bridge.onState((state) => {
      off();
      resolve(state);
    });
  });
}

function frameStore(bridge: FrameBridgeApi): PanelStore {
  return {
    get: (key) => bridge.store({ op: "get", key }).then((answer) => answer.value as StoreValue),
    set: (key, value) => bridge.store({ op: "set", key, value }).then(() => undefined),
    delete: (key) => bridge.store({ op: "delete", key }).then(() => undefined),
    list: (prefix) =>
      bridge
        .store(prefix === undefined ? { op: "list" } : { op: "list", prefix })
        .then((answer) => (answer.entries ?? []) as StoreEntry[]),
    subscribe: (listener) => bridge.onStore(listener),
  };
}

function frameReads(
  config: PanelFrameConfig,
  bridge: FrameBridgeApi,
  warn: (...args: unknown[]) => void,
): PanelReads {
  const declared = new Set<string>(config.reads);
  const open = (
    name: string,
    args: Record<string, unknown>,
    listener: (value: unknown) => void,
  ): (() => void) => {
    const subscription = bridge.subscribe(name, args, listener, (error) =>
      // i18n-exempt: not shown (console text)
      warn(`panel read "${name}" failed:`, error),
    );
    // i18n-exempt: not shown (console text)
    subscription.ready.catch((error: unknown) => warn(`panel read "${name}" refused:`, error));
    return () => {
      void subscription.unsubscribe().catch(() => {});
    };
  };
  const subscribe = (name: string, second: unknown, third?: unknown): (() => void) => {
    if (name === "sql") {
      if (config.sql.length === 0) throw new Error(undeclaredViewsMessage());
      const listener = third as (answer: SqlAnswer) => void;
      return open("sql", second as Record<string, unknown>, (value) =>
        listener(value as SqlAnswer),
      );
    }
    if (!declared.has(name)) throw new Error(undeclaredReadMessage(name));
    // A read that takes arguments - one task by its id, closed work by its
    // words, a knowledge collection by its scope - has its listener third;
    // every other read takes nothing.
    if (typeof third === "function") {
      return open(name, second as Record<string, unknown>, third as (value: unknown) => void);
    }
    return open(name, {}, second as (value: unknown) => void);
  };
  return { subscribe: subscribe as PanelReads["subscribe"] };
}

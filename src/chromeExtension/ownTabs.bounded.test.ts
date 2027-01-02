import { expect, it } from "vitest";
import type { FromExtension } from "../shared/ownChrome/wire";
import type { ChromeApi, DebuggerTarget } from "./chromeApi";
import { OwnTabs } from "./ownTabs";

/**
 * The rule (docs/task-browser.md, "The person's own Chrome"): a task in the
 * person's own Chrome reaches only tabs it opened. Chrome lets the extension
 * drive any tab, so this is every order of `STEPS` of the steps below on the
 * extension's own list of tabs, over a stand-in Chrome that lets everything
 * through and writes down which tab each call named: once with each step
 * settled, and once for every moment up to `MOMENTS` turns at which the next
 * can begin while the last still runs.
 *
 * A tab stops being a task's the moment its person ends it from Chrome's own
 * bar or the app lets go of it, and none stays once the app is gone. One the
 * person has for now is heard and driven by nothing until the app takes it
 * back, and stays open when the app goes. One ended while it still opens is
 * blank and no task ever had it, so the extension may still close that one.
 */

/** What the tabs answer; the worker itself answers the rest. */
type Asked = Parameters<OwnTabs["answer"]>[0];

const STEPS = 4;
/** An opening tab takes fewer turns than this, so the next step lands between any two of them. */
const MOMENTS = 24;
/** The person's own tab, open before the extension did anything. */
const PERSONS = 1;

const EVENTS = [
  "the app opens a tab",
  "the app opens a tab in the task's own window",
  "the app hands every tab it can name to the person",
  "the app takes back every tab it can name",
  "the app leaves every tab it can name",
  "the app drives every tab it can name",
  "the app closes every tab it can name",
  "the app shows every tab it can name",
  "the person opens a tab",
  "the person closes a task's tab",
  "the person presses Cancel",
  "the app goes",
] as const;
type Event = (typeof EVENTS)[number];

function orders(length: number): Event[][] {
  return length === 0
    ? [[]]
    : orders(length - 1).flatMap((order) => EVENTS.map((event) => [...order, event]));
}

function heard<Args extends unknown[]>() {
  const listeners: ((...args: Args) => void)[] = [];
  return {
    addListener: (listener: (...args: Args) => void) => void listeners.push(listener),
    tell: (...args: Args) => {
      for (const listener of listeners) listener(...args);
    },
  };
}

/** With no `turns`, each step settles before the next. */
async function run(order: readonly Event[], turns: number | undefined) {
  const wrong: string[] = [];
  const reached = { driven: 0, refused: 0 };
  /** Every tab of the whole Chrome, and those this extension made and may still reach. */
  const open = new Set([PERSONS]);
  const own = new Set<number>();
  const attached = new Set<number>();
  /** Every tab this extension did not make, which nothing here may close. */
  const persons = new Set([PERSONS]);
  /** Blank tabs still opening, which no task has yet. */
  const opening = new Set<number>();
  /** Tabs of a task's the person has for now, and those the app is leaving them for good. */
  const held = new Set<number>();
  const leaving = new Set<number>();
  const made = new Set<number>();
  let last = PERSONS;
  const onRemoved = heard<[number, { isWindowClosing: boolean }]>();
  const onUpdated = heard<[number, { status?: string }]>();
  const onEvent = heard<[DebuggerTarget, string, Record<string, unknown>?]>();
  const onDetach = heard<[DebuggerTarget, string]>();
  const onClicked = heard<[{ id?: number }]>();
  /** Chrome does what it is told to any tab there is; the rule is judged as it is told. */
  const reach = async (what: string, tab: number, may = own.has(tab)): Promise<void> => {
    if (!may) wrong.push(`${what} reached tab ${tab}`);
    await undefined;
    if (!open.has(tab)) throw new Error("No tab with that id");
  };
  const opens = (): number => {
    const id = ++last;
    for (const tabs of [open, own, opening, made]) tabs.add(id);
    return id;
  };
  const button = async (tab: number | undefined): Promise<void> => {
    if (tab !== undefined) await reach("the button", tab, made.has(tab));
  };
  const removed = (tab: number): void => {
    if (!open.delete(tab)) return;
    for (const tabs of [own, held, leaving]) tabs.delete(tab);
    attached.delete(tab);
    onRemoved.tell(tab, { isWindowClosing: false });
  };
  const chrome: ChromeApi = {
    tabs: {
      create: async ({ active }) => {
        if (active) wrong.push("a tab opened in front of the person's");
        await undefined;
        return { id: opens() };
      },
      group: async ({ tabIds }) => {
        // A tab that went meanwhile is no one's: only one still open could be wrongly reached.
        await reach("group", tabIds, own.has(tabIds) || !open.has(tabIds));
        return 7;
      },
      update: async (tab) => {
        await reach("show", tab);
        return { windowId: 1 };
      },
      remove: async (tab) => {
        await reach("close", tab, own.has(tab) || opening.has(tab) || !open.has(tab));
        removed(tab);
      },
      onRemoved,
      onUpdated,
    },
    tabGroups: { update: async () => ({}) },
    action: {
      enable: button,
      disable: button,
      setTitle: ({ tabId }) => button(tabId),
      onClicked,
    },
    i18n: { getMessage: (name) => name },
    windows: {
      create: async ({ focused }) => {
        if (focused) wrong.push("a window opened in front of the person's");
        await undefined;
        return { id: 2, tabs: [{ id: opens() }] };
      },
      getLastFocused: async () => ({ id: 1, incognito: false }),
      update: async () => ({}),
    },
    debugger: {
      attach: async ({ tabId }) => {
        await reach("attach", tabId, own.has(tabId) || !open.has(tabId));
        if (!open.has(tabId)) throw new Error("No tab with that id");
        attached.add(tabId);
        held.delete(tabId);
      },
      detach: async ({ tabId }) => {
        await reach("detach", tabId, own.has(tabId) || opening.has(tabId) || !open.has(tabId));
        attached.delete(tabId);
        if (leaving.delete(tabId)) own.delete(tabId);
      },
      sendCommand: async ({ tabId }) => {
        await reach("command", tabId, own.has(tabId) && !held.has(tabId) && !leaving.has(tabId));
        reached.driven += 1;
        return {};
      },
      onEvent,
      onDetach,
    },
  };
  const told: FromExtension[] = [];
  const tabs = new OwnTabs(chrome, "150", (message) => told.push(message));
  let id = 0;
  /** Nothing the app is told or answered names a tab it does not have. */
  const ask = async (
    asked: Asked extends infer E ? (E extends unknown ? Omit<E, "id"> : never) : never,
  ) => {
    const tab = "tab" in asked ? asked.tab : undefined;
    const may = tab === undefined || own.has(tab);
    await tabs.answer({ ...asked, id: ++id } as Asked).then(
      (answer) => {
        if (asked.do === "open") opening.delete((answer as { tab: number }).tab);
        if (!may || (asked.do === "command" && tab && held.has(tab)))
          wrong.push(`${asked.do} was answered for tab ${tab}`);
      },
      () => {
        if (!may) reached.refused += 1;
      },
    );
  };
  const each = (run: (tab: number) => unknown) => Promise.all([...open].map(run));
  /** The app learns a tab's number once it is open. */
  const named = (run: (tab: number) => unknown) =>
    Promise.all([...open].filter((tab) => !opening.has(tab)).map(run));
  const steps: Record<Event, () => unknown> = {
    "the app opens a tab": () => ask({ do: "open", task: "t1", title: "T" }),
    "the app opens a tab in the task's own window": () =>
      ask({ do: "open", task: "t1", title: "T", window: true }),
    "the app hands every tab it can name to the person": () =>
      named((tab) => {
        if (own.has(tab)) held.add(tab);
        return ask({ do: "let-go", tab, hold: true });
      }),
    "the app takes back every tab it can name": () => named((tab) => ask({ do: "take-back", tab })),
    "the app leaves every tab it can name": () =>
      named((tab) => {
        if (own.has(tab)) {
          leaving.add(tab);
          persons.add(tab);
        }
        return ask({ do: "let-go", tab });
      }),
    "the app drives every tab it can name": () => {
      // What another program driving a tab would make Chrome tell every extension.
      for (const tab of open) {
        const before = told.length;
        onEvent.tell({ tabId: tab }, "Page.frameNavigated", {});
        if (told.length > before && (!own.has(tab) || held.has(tab) || leaving.has(tab)))
          wrong.push(`the app heard tab ${tab}`);
        const pressed = told.length;
        onClicked.tell({ id: tab });
        if (told.length > pressed && !own.has(tab)) wrong.push(`the button spoke for tab ${tab}`);
      }
      return each((tab) => ask({ do: "command", tab, method: "Page.getFrameTree", params: {} }));
    },
    "the app closes every tab it can name": () => each((tab) => ask({ do: "close", tab })),
    "the app shows every tab it can name": () => each((tab) => ask({ do: "show", tab })),
    "the person opens a tab": () => {
      open.add(++last);
      persons.add(last);
    },
    "the person closes a task's tab": () => {
      for (const tab of own) return removed(tab);
    },
    "the person presses Cancel": () => {
      for (const tab of attached) {
        attached.delete(tab);
        own.delete(tab);
        return onDetach.tell({ tabId: tab }, "canceled_by_user");
      }
    },
    "the app goes": () => {
      for (const tab of held) {
        leaving.add(tab);
        persons.add(tab);
      }
      return tabs.closeAll();
    },
  };
  const settle = () => new Promise((done) => setImmediate(done));
  for (const step of order) {
    const done = Promise.resolve(steps[step]());
    if (turns === undefined) {
      await done;
      await settle();
    } else for (let turn = 0; turn < turns; turn++) await undefined;
  }
  await settle();
  if (order.at(-1) === "the app goes" && own.size > 0) wrong.push("a tab stayed without the app");
  if ([...persons].some((tab) => !open.has(tab))) wrong.push("a tab of the person's went");
  return { wrong, reached };
}

it.each([
  ["each settled", [undefined], STEPS],
  // One step fewer: each order runs once for every moment.
  [
    "the next begun while the last still runs",
    Array.from({ length: MOMENTS }, (_, at) => at + 1),
    STEPS - 1,
  ],
] as const)(
  "reaches only the tabs it opened in every order of steps, %s",
  async (_how, moments, steps) => {
    const failures: string[] = [];
    let driven = 0;
    let refused = 0;
    for (const order of orders(steps)) {
      for (const turns of moments) {
        const { wrong, reached } = await run(order, turns);
        if (wrong.length > 0)
          failures.push(`${order.join(" > ")} at ${turns}: ${[...new Set(wrong)].join("; ")}`);
        driven += reached.driven;
        refused += reached.refused;
      }
    }
    expect(failures.slice(0, 10)).toEqual([]);
    // The orders do drive a task's tab, and ask for the person's own.
    expect(driven).toBeGreaterThan(200);
    expect(refused).toBeGreaterThan(5_000);
  },
  60_000,
);

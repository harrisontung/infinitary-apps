/** The part of Chrome's extension interface this extension uses, and no more; a test gives its own. */

type Heard<Args extends unknown[]> = { addListener: (listener: (...args: Args) => void) => void };

export type DebuggerTarget = { tabId?: number; sessionId?: string };

export type ChromeApi = {
  tabs: {
    create: (tab: { windowId: number; url: string; active: boolean }) => Promise<{ id?: number }>;
    group: (into: {
      tabIds: number;
      groupId?: number;
      createProperties?: { windowId: number };
    }) => Promise<number>;
    update: (tab: number, to: { active: boolean }) => Promise<{ windowId: number } | undefined>;
    remove: (tab: number) => Promise<void>;
    onRemoved: Heard<[tab: number, how: { isWindowClosing: boolean }]>;
    onUpdated: Heard<[tab: number, change: { status?: string }]>;
  };
  action: {
    enable: (tab?: number) => Promise<void>;
    disable: (tab?: number) => Promise<void>;
    setTitle: (to: { tabId: number; title: string }) => Promise<void>;
    onClicked: Heard<[tab: { id?: number }]>;
  };
  i18n: { getMessage: (name: string) => string };
  tabGroups: {
    update: (group: number, to: { title: string; color: string }) => Promise<unknown>;
  };
  windows: {
    create: (window: {
      url: string;
      focused: boolean;
      type: string;
    }) => Promise<{ id?: number; tabs?: { id?: number }[] } | undefined>;
    getLastFocused: (of: { windowTypes: string[] }) => Promise<{ id?: number; incognito: boolean }>;
    update: (window: number, to: { focused: boolean }) => Promise<unknown>;
  };
  debugger: {
    attach: (target: { tabId: number }, version: string) => Promise<void>;
    detach: (target: { tabId: number }) => Promise<void>;
    sendCommand: (
      target: { tabId: number; sessionId?: string },
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>;
    onEvent: Heard<[source: DebuggerTarget, method: string, params?: Record<string, unknown>]>;
    onDetach: Heard<[source: DebuggerTarget, reason: string]>;
  };
};

export type Port = {
  postMessage: (message: unknown) => void;
  disconnect: () => void;
  onMessage: Heard<[message: unknown]>;
  onDisconnect: Heard<[]>;
};

/** What only the worker itself uses: its start, its clock and its way to the app. */
export type WorkerApi = ChromeApi & {
  alarms: {
    create: (name: string, when: { periodInMinutes: number }) => unknown;
    onAlarm: Heard<[]>;
  };
  runtime: {
    connectNative: (name: string) => Port;
    onStartup: Heard<[]>;
    onInstalled: Heard<[]>;
    lastError?: { message?: string };
  };
  management: { uninstallSelf: (how: { showConfirmDialog: boolean }) => Promise<void> };
};

import { openChannel } from "@shared/ownChrome/channel";
import { type FromExtension, RELAY_NAME, type ToExtension } from "@shared/ownChrome/wire";
import type { WorkerApi } from "./chromeApi";
import { isTheApp, ownIdentity } from "./identity";
import { OwnTabs } from "./ownTabs";

/**
 * The extension's one worker: it finds the app through the relay the app
 * registered, and carries the app's words to the tabs it opened
 * (docs/task-browser.md, "The person's own Chrome"). It shows one button on a
 * task's tab, reads nothing on its own, and holds no rule about where a task
 * may go.
 */

declare const chrome: WorkerApi;

/** The open connection keeps this worker running, so only a closed one needs to be tried again. */
const TRY_EVERY_MINUTES = 0.5;

let say: ((message: FromExtension) => void) | undefined;
let connected = false;
const version = /Chrome\/([\d.]+)/.exec(navigator.userAgent)?.[1] ?? "";
const tabs = new OwnTabs(chrome, version, (message) => say?.(message));

async function connect(): Promise<void> {
  if (connected) return;
  connected = true;
  const identity = await ownIdentity();
  const port = chrome.runtime.connectNative(RELAY_NAME);
  const gone = (): void => {
    if (!connected) return;
    connected = false;
    say = undefined;
    void tabs.closeAll();
  };
  const channel = openChannel({
    end: "extension",
    identity,
    trusts: isTheApp,
    post: (message) => port.postMessage(message),
    onOpen: ({ send }) => {
      say = send;
      send({ version } satisfies FromExtension);
    },
    onMessage: (message) => {
      const asked = message as ToExtension;
      const answer = say;
      if (asked.do === "remove") {
        void tabs
          .leaveAll()
          .then(() => chrome.management.uninstallSelf({ showConfirmDialog: false }));
        return;
      }
      tabs.answer(asked).then(
        (ok) => answer?.({ id: asked.id, ok: ok ?? {} }),
        (error: unknown) =>
          answer?.({ id: asked.id, error: error instanceof Error ? error.message : String(error) }),
      );
    },
    onRefused: () => {
      port.disconnect();
      gone();
    },
  });
  port.onMessage.addListener(channel.receive);
  port.onDisconnect.addListener(() => {
    // Read so Chrome does not log it: no app to reach is the ordinary case.
    void chrome.runtime.lastError;
    gone();
  });
}

const tryNow = (): void => {
  connect().catch(() => {
    connected = false;
  });
};

chrome.alarms.create("connect", { periodInMinutes: TRY_EVERY_MINUTES });
chrome.alarms.onAlarm.addListener(tryNow);
chrome.runtime.onStartup.addListener(tryNow);
chrome.runtime.onInstalled.addListener(tryNow);
tryNow();

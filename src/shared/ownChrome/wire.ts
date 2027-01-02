/**
 * What the app and Infinitary's extension in the person's own Chrome say to
 * each other (docs/task-browser.md, "The person's own Chrome"), inside the
 * channel that proves both ends (`./channel.ts`). Both ends are built from
 * this file, so neither keeps a copy of the other's words.
 */

/**
 * The commands between the two ends. They are of different ages most of the
 * time, since Chrome updates the extension and the app updates on a click, and
 * an end whose number is another is refused by name, so each raise turns the
 * person's Chrome off until both have it. Raise it when a new kind of message
 * passes between them or one changes, when a method, a field, an end's check on
 * what a field may hold, an event, a script's name or what it takes changes,
 * when what a script answers or the guard tells the app does, and for a fix to
 * a script that no page may go on without. Any other change to a script's text
 * leaves it as it is.
 */
export const WIRE_VERSION = 2;

/** The native messaging host's name, which the extension asks Chrome for and the app registers. */
export const RELAY_NAME = "com.getinfinitary.own_chrome";

/** The extension's id, which its manifest's `key` fixes: the one caller the relay's registration admits. */
export const EXTENSION_ID = "npgekppfdahbpgdcnhmbijpoafkpfloi";

/** The extension's page in the Chrome Web Store, which the person's own Chrome adds it from. */
export const STORE_PAGE = `https://chromewebstore.google.com/detail/${EXTENSION_ID}`;

/** Whether that page is published: until it is, only a build of this source with a stand-in for it can turn the setting on. */
export const STORE_LISTED = false;

/**
 * The extension's own page command, beside Chrome's: answer a paused page
 * with its own body under the policy that lets it open no window and save no
 * download. The body never leaves the browser, and the app names no other.
 */
export const ANSWER_SEALED = "Infinitary.answerSealed";

/** What the app asks of the extension. */
export type ToExtension =
  /**
   * A new background tab in the task's own group, attached and on a blank page; answers its number and Chrome's version.
   * With `window`, the group is in a window of the task's own, behind the person's.
   */
  | { id: number; do: "open"; task: string; title: string; window?: true }
  | {
      id: number;
      do: "command";
      tab: number;
      session?: string;
      method: string;
      params: Record<string, unknown>;
    }
  | { id: number; do: "close"; tab: number }
  /** Put a tab in front for the person, in its own window. */
  | { id: number; do: "show"; tab: number }
  /**
   * Let go of a tab and leave it open: nothing of it is heard and no command reaches it. With `hold` it is the
   * person's for now and may be taken back; without, it is theirs for good.
   */
  | { id: number; do: "let-go"; tab: number; hold?: true }
  /** Attach again to a tab held for the person. */
  | { id: number; do: "take-back"; tab: number }
  /** The person turned the setting off: the extension takes itself out of Chrome. */
  | { id: number; do: "remove" };

/**
 * Why a tab went without the app closing it: `cancelled` from Chrome's own
 * bar, `closed` with its tab or its group, `lost` with its window or the
 * whole Chrome, or when Chrome let go of it otherwise.
 */
export type TabEnd = "cancelled" | "closed" | "lost";

/** What the extension tells the app. */
export type FromExtension =
  | { id: number; ok: unknown }
  | { id: number; error: string }
  | { tab: number; session?: string; event: string; params: Record<string, unknown> }
  | { tab: number; ended: TabEnd }
  /** The person pressed the extension's button on one of a task's tabs: control, or its return. */
  | { tab: number; pressed: true }
  /** Said once as the two ends join: the version of the Chrome it is in. */
  | { version: string };

/** The largest file an upload or a saved answer carries, in bytes: each travels as one message. */
export const FILE_BYTES = 48 * 1024 * 1024;

/** The extension's answer when a page's file is larger than `FILE_BYTES`. */
export const TOO_LARGE = "too-large";

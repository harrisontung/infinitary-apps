import { parseInvokeRequest } from "@shared/ipc";
import type { BrowserViewer } from "../browser/browserViews";
import type { CoreServices } from "../coreServices";

/**
 * What a window says of itself on its own connection: whether it is in front,
 * whether someone is at its computer (docs/notifications.md), and what waits
 * in its cards' reply fields (docs/card-authoring.md, "Files that wait
 * elsewhere"). Each is kept for that connection's device.
 */
export type WindowSaid = "inf:window:front" | "inf:window:someone-here" | "inf:cards:waiting";

export function isWindowSaid(channel: string): channel is WindowSaid {
  return Object.hasOwn(WINDOW_SAID_REFUSED, channel);
}

export function hearWindow(
  services: Pick<CoreServices, "someoneHere" | "cardDrafts">,
  viewer: BrowserViewer,
  channel: WindowSaid,
  rawArgs: unknown,
): { ok: true } {
  if (channel === "inf:cards:waiting") {
    const [pages] = parseInvokeRequest(channel, rawArgs);
    services.cardDrafts.waiting.hear(viewer, pages);
    return { ok: true };
  }
  const [said] = parseInvokeRequest(channel, rawArgs);
  services.someoneHere[channel === "inf:window:front" ? "front" : "here"](viewer, said);
  return { ok: true };
}

const refused = (): never => {
  // i18n-exempt: an error for a caller that is not a window, never shown
  throw new Error("Only a window says this of itself, on its own connection.");
};

/** The same requests from something that is not a window. */
export const WINDOW_SAID_REFUSED: Record<WindowSaid, () => never> = {
  "inf:window:front": refused,
  "inf:window:someone-here": refused,
  "inf:cards:waiting": refused,
};

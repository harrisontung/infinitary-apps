import type { HostBrowserBox, HostBrowserViewport } from "@core/host";
import type { SessionSend } from "./taskBrowserFrames";

/**
 * The part of an element the window shows, or none when nothing of it shows:
 * a click lands there, never off the page. The browser measures it in its own
 * document, so it is moved and cut by the frame that document sits in. `node`
 * names it as the browser's protocol does.
 */
export async function shownPart(
  sendTo: SessionSend,
  element: { node: Record<string, unknown>; sessionId: string | undefined },
  frame: { x: number; y: number; clip: HostBrowserBox } | undefined,
  size: HostBrowserViewport,
): Promise<HostBrowserBox | null> {
  const { quads } = await sendTo<{ quads?: number[][] }>(
    "DOM.getContentQuads",
    element.node,
    element.sessionId,
  );
  const quad = quads?.[0];
  if (!quad || quad.length < 8) return null;
  const dx = frame?.x ?? 0;
  const dy = frame?.y ?? 0;
  const xs = [quad[0], quad[2], quad[4], quad[6]].map((x) => (x ?? 0) + dx);
  const ys = [quad[1], quad[3], quad[5], quad[7]].map((y) => (y ?? 0) + dy);
  const clip = frame?.clip ?? { x: 0, y: 0, width: size.width, height: size.height };
  const left = Math.max(0, clip.x, Math.min(...xs));
  const top = Math.max(0, clip.y, Math.min(...ys));
  const right = Math.min(size.width, clip.x + clip.width, Math.max(...xs));
  const bottom = Math.min(size.height, clip.y + clip.height, Math.max(...ys));
  if (right - left < 1 || bottom - top < 1) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

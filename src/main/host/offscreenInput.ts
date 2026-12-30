import type { FramePoint, PageFrames, SessionSend } from "./taskBrowserFrames";

/**
 * Sends a page's input, some of it only once its place was found. `leaves`
 * runs as the input goes out, never before; one it throws for is not sent.
 */
export type InputSend = <T = Record<string, unknown>>(
  method: string,
  params?: Record<string, unknown>,
  sessionId?: string,
  leaves?: () => void,
) => Promise<T>;

/** Input whose place the browser finds itself, so it goes out as it is asked for. */
export function inputAtOnce(send: SessionSend): InputSend {
  return async (method, params, sessionId, leaves) => {
    leaves?.();
    return send(method, params, sessionId);
  };
}

/**
 * Pointer input to a page drawn offscreen (docs/task-browser.md, "Frames").
 * The browser finds the frame under a pointer event from what its window
 * last showed, and an offscreen page shows no window: an event sent to the
 * page stays in the page's own document, even over a frame from another
 * site. Its search starts at the session an event is sent on, though, so
 * this finds the frame first and sends the event on that frame's session,
 * at the same place in the frame.
 *
 * Finding a frame asks the page, so each input waits until the one before
 * it was sent: a key never overtakes the press before it. It never waits
 * for that one's answer, which a press that opens a dialog holds back.
 */
export function inputThroughFrames(send: SessionSend, frames: () => PageFrames): InputSend {
  let lastSent: Promise<void> = Promise.resolve();
  /** The frames the last press went into, from the page down, until its release. */
  let pressed: FramePoint["chain"] | undefined;

  /** Where an event goes, and the frames that hold the press once it went there. */
  const reach = async (
    event: Record<string, unknown>,
  ): Promise<{ at: FramePoint; holds: FramePoint["chain"] | undefined }> => {
    const point = { x: Number(event.x), y: Number(event.y) };
    if (event.type === "mouseWheel") return { at: await frames().at(point), holds: pressed };
    if (event.type === "mousePressed") {
      const at = await frames().at(point);
      return { at, holds: at.chain };
    }
    // As a real mouse does, a drag stays with the frame it began in, wherever
    // the pointer goes; that frame may have gone away since.
    const released = event.type === "mouseReleased";
    const held = released || Number(event.buttons ?? 0) > 0 ? pressed : undefined;
    const at = (held && (await frames().within(held, point))) ?? (await frames().at(point));
    return { at, holds: released ? undefined : held };
  };

  return async <T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    leaves?: () => void,
  ): Promise<T> => {
    if (sessionId || !/^Input\./.test(method)) {
      leaves?.();
      return send<T>(method, params, sessionId);
    }
    const before = lastSent;
    let isSent = (): void => undefined;
    lastSent = new Promise((resolve) => {
      isSent = resolve;
    });
    await before;
    let answer: Promise<T>;
    try {
      if (method === "Input.dispatchMouseEvent") {
        const { at, holds } = await reach(params);
        leaves?.();
        pressed = holds;
        answer = send<T>(method, { ...params, x: at.x, y: at.y }, at.chain.at(-1)?.sessionId);
      } else {
        leaves?.();
        answer = send<T>(method, params);
      }
    } finally {
      isSent();
    }
    return answer;
  };
}

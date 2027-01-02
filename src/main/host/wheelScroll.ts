import { namedScript } from "./namedScripts";

export { canStillScrollExpression } from "./pageScripts";

/**
 * A wheel scroll of a task page (docs/task-browser.md, "Input actions").
 * The wheel is real input. It lands on a later frame than the protocol
 * call returns, later still on a busy computer, so the call waits for that
 * scroller's `scrollend` before it returns. A wheel that cannot move the
 * page does not wait that bound.
 */

/** How long a wheel scroll waits for the page to say its scroll ended. */
export const SCROLL_END_MS = 1_000;
/**
 * How long after that bound the host stops waiting. A page that replaces
 * its own timer or listener cannot hold the answer for the command's limit.
 */
export const SCROLL_END_MARGIN_MS = 50;

export type ProtocolSend = <T = Record<string, unknown>>(
  method: string,
  params?: Record<string, unknown>,
) => Promise<T>;

/**
 * Send one wheel and return only after that scroller's scroll has ended, or
 * after the bound when the page never says so. Already at that edge: send
 * the wheel and return, so a scroll that cannot move does not wait the bound.
 */
export async function wheelScroll(
  send: ProtocolSend,
  direction: "up" | "down",
  size: { width: number; height: number },
  boundMs = SCROLL_END_MS,
): Promise<void> {
  const x = size.width / 2;
  const y = size.height / 2;
  let objectId: string | undefined;
  try {
    const armed = await send<{ result?: { objectId?: string; value?: unknown } }>(
      "Runtime.evaluate",
      {
        expression: namedScript("canStillScroll", direction, x, y, boundMs),
        awaitPromise: false,
      },
    );
    if (armed.result?.value !== false) objectId = armed.result?.objectId;
  } catch {
    // The wheel still goes out. Without a listener the caller cannot wait.
  }
  await send("Input.dispatchMouseEvent", {
    type: "mouseWheel",
    x,
    y,
    deltaX: 0,
    deltaY: (direction === "down" ? 1 : -1) * Math.round(size.height * 0.8),
  });
  if (!objectId) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hostBound = new Promise<void>((done) => {
    timer = setTimeout(done, boundMs + SCROLL_END_MARGIN_MS);
  });
  const page = send("Runtime.awaitPromise", {
    promiseObjectId: objectId,
    returnByValue: true,
  }).then(
    () => undefined,
    () => undefined,
  );
  try {
    await Promise.race([page, hostBound]);
  } finally {
    clearTimeout(timer);
  }
}

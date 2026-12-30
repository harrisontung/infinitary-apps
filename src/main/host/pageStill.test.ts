import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { inputAtOnce } from "./offscreenInput";
import type { ProtocolState } from "./pageProtocol";
import { inputsBesideStill } from "./pageStill";
import type { SessionSend } from "./taskBrowserFrames";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** A page whose still never ends, and the types of the inputs it was sent. */
function besideLongStill() {
  const sent: unknown[] = [];
  const send: SessionSend = async <T>(_method: string, params?: Record<string, unknown>) => {
    sent.push(params?.type);
    return {} as T;
  };
  const state = {
    still: new Promise<void>(() => undefined),
    besideStill: new Set<Promise<void>>(),
  } as ProtocolState;
  return { sent, input: inputsBesideStill(inputAtOnce(send), state) };
}

// docs/task-browser.md, "Pictures for a small view": an input waits for a
// still at most a second, and a page stopped on a dialog never ends one.
it("sends a press and its release one second into a still that never ends, in order", async () => {
  const { sent, input } = besideLongStill();
  const press = input("Input.dispatchMouseEvent", { type: "mousePressed" });
  const release = input("Input.dispatchMouseEvent", { type: "mouseReleased" });

  await vi.advanceTimersByTimeAsync(999);
  expect(sent).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(sent).toEqual(["mousePressed", "mouseReleased"]);
  await Promise.all([press, release]);
});

// GitHub issue 2575, docs/task-browser.md, "A code editor": a fill's inputs
// end with its command, whose page may be the captain's by the time a still ends.
it("never sends an input that still waited when its command ended, and sends the ones after it", async () => {
  const { sent, input } = besideLongStill();
  const command = new AbortController();
  const over = new Error("over");
  const late = input("Input.dispatchKeyEvent", { type: "rawKeyDown" }, undefined, command.signal);
  const refused = expect(late).rejects.toBe(over);
  const next = input("Input.dispatchMouseEvent", { type: "mousePressed" });
  await vi.advanceTimersByTimeAsync(500);
  command.abort(over);
  await vi.advanceTimersByTimeAsync(500);
  await refused;
  await next;
  expect(sent).toEqual(["mousePressed"]);
});

it.each([
  ["Input.dispatchKeyEvent", "rawKeyDown", "keyUp"],
  ["Input.dispatchMouseEvent", "mousePressed", "mouseReleased"],
])("releases what a command had pressed before it ended: %s", async (method, down, up) => {
  const { sent, input } = besideLongStill();
  const command = new AbortController();
  const press = input(method, { type: down }, undefined, command.signal);
  await vi.advanceTimersByTimeAsync(1_000);
  await press;
  const release = input(method, { type: up }, undefined, command.signal);
  command.abort(new Error("over"));
  await vi.advanceTimersByTimeAsync(1_000);
  await release;
  expect(sent).toEqual([down, up]);
});

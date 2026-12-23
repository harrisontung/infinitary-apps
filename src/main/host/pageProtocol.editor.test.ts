import { runInNewContext } from "node:vm";
import type { HostPageEvents } from "@core/host";
import { describe, expect, it } from "vitest";
import { AskGrants, type ProtocolPage, protocolCommands, protocolState } from "./pageProtocol";

/**
 * Filling a code editor in a frame from another site (docs/task-browser.md,
 * "A code editor"). GitHub issue 2575 asks that a fill which did not take
 * says so. Such a frame draws in no order with the page around it, so the
 * host waits for the frame's own next frames before it reads the editor
 * back; the outer page's would let it miss a change the frame makes then.
 *
 * The frame is a stand-in, since a real one draws in no fixed order with the
 * page around it and shows the early read only now and then. It runs the
 * host's own page scripts, and its frames come only when its own session
 * waits for them. Real editors are driven end to end in
 * tests/e2e/task-browser-code-editor.spec.ts.
 */

const FRAME_SESSION = "frame-session";
/** The first frame's elements are numbered from here (`PageFrames`). */
const IN_FRAME = 2 ** 31;

class DataTransfer {
  private text = "";
  setData = (_type: string, text: string): void => {
    this.text = text;
  };
  getData = (): string => this.text;
}

class ClipboardEvent extends Event {
  readonly clipboardData: DataTransfer;
  constructor(type: string, init: EventInit & { clipboardData: DataTransfer }) {
    super(type, init);
    this.clipboardData = init.clipboardData;
  }
}

/** A page whose one frame holds a code editor; `inNextFrame` is what the frame does to its text after a change. */
async function framedEditor(inNextFrame: (body: string) => string) {
  let body = "<h1>Original body</h1>\n<p>Original footer</p>";
  let allSelected = false;
  let nextFrame: (() => void) | undefined;
  const input = Object.assign(new EventTarget(), {
    isConnected: true,
    matches: () => true,
    getRootNode: () => ({ activeElement: input }),
  });
  input.addEventListener("paste", (event) => {
    const text = (event as ClipboardEvent).clipboardData.getData();
    body = allSelected ? text : text + body;
    allSelected = false;
    nextFrame = () => {
      body = inNextFrame(body);
    };
  });
  input.addEventListener("copy", (event) => {
    event.preventDefault();
    (event as ClipboardEvent).clipboardData.setData("text/plain", allSelected ? body : "");
  });
  const page: ProtocolPage = {
    sendTo: async <T>(
      method: string,
      params: Record<string, unknown> = {},
      sessionId?: string,
    ): Promise<T> => {
      if (method === "Input.dispatchKeyEvent" && params.key === "a") allSelected = true;
      if (sessionId !== FRAME_SESSION) return {} as T;
      if (method === "DOM.resolveNode") return { object: { objectId: "input" } } as T;
      if (method === "Runtime.evaluate") {
        nextFrame?.();
        nextFrame = undefined;
      }
      if (method !== "Runtime.callFunctionOn") return {} as T;
      const script = runInNewContext(`(${params.functionDeclaration})`, {
        DataTransfer,
        ClipboardEvent,
        navigator: { platform: "MacIntel" },
      }) as (...values: unknown[]) => unknown;
      const values = (params.arguments as { value: unknown }[]).map(({ value }) => value);
      return { result: { value: script.apply(input, values) } } as T;
    },
    events: new Proxy({} as HostPageEvents, { get: () => () => undefined }),
    onRefused: () => undefined,
    allow: () => false,
    grants: new AskGrants(),
    alive: () => true,
    url: () => "https://mail.example/templates",
    clipboard: {
      readText: () => "",
      keep: () => undefined,
      clear: () => undefined,
      empty: () => true,
    },
  };
  const state = protocolState(page, { width: 800, height: 600 });
  await state.frames.onEvent(
    "Target.attachedToTarget",
    { sessionId: FRAME_SESSION, targetInfo: { type: "iframe", targetId: "frame-target" } },
    undefined,
  );
  return { commands: protocolCommands(page, state), body: () => body };
}

describe("a code editor in a frame from another site", () => {
  const TEXT = "<table>\n  <tr></tr>\n</table>";

  it("is replaced once its own document has drawn the change", async () => {
    const { commands, body } = await framedEditor((entered) => entered);
    expect(await commands.replaceEditor(IN_FRAME + 7, TEXT)).toBe("replaced");
    expect(body()).toBe(TEXT);
  });

  it("is never called replaced when its document changes the text in its next frame", async () => {
    const { commands, body } = await framedEditor((entered) => entered.replaceAll("  ", ""));
    expect(await commands.replaceEditor(IN_FRAME + 7, TEXT)).toBe("unverified");
    expect(body()).toBe("<table>\n<tr></tr>\n</table>");
  });
});

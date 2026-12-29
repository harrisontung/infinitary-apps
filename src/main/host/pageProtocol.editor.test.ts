import { runInNewContext } from "node:vm";
import type { HostPageEvents } from "@core/host";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EDITOR_DRAWN_MS } from "./codeEditor";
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
 * waits for them. tests/e2e/task-browser-code-editor.spec.ts drives the
 * browser itself, against a page's stand-in modeled on Monaco.
 */

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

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

type Frame = {
  /** What the frame does to its text in its next frame after a change. */
  inNextFrame?: (body: string) => string;
  /** How long its next two frames take to come; Infinity for a frame that never draws. */
  drawsIn?: number;
  /**
   * The editor answers a copy as CodeMirror 5 does: it leaves the copy to the
   * browser, with the selected text, or the caret's line, in its input.
   */
  leavesCopy?: boolean;
  /** The page keeps the select-all key for itself. */
  ownKey?: boolean;
};

/** A page whose one frame holds a code editor of two lines, its caret at the start. */
async function framedEditor({
  inNextFrame = (body) => body,
  drawsIn = 0,
  leavesCopy = false,
  ownKey = false,
}: Frame = {}) {
  let body = "<h1>Original body</h1>\n<p>Original footer</p>";
  let allSelected = false;
  /** Each key pressed and each time the editor was given the focus. */
  const inputs: unknown[] = [];
  let nextFrame: (() => void) | undefined;
  const input = Object.assign(new EventTarget(), {
    isConnected: true,
    value: "",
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
    const copied = allSelected ? body : `${body.split("\n")[0]}\n`;
    if (leavesCopy) {
      input.value = copied;
      return;
    }
    event.preventDefault();
    (event as ClipboardEvent).clipboardData.setData("text/plain", copied);
  });
  const pressed = (key: unknown): void => {
    inputs.push(key);
    if (key === "a" && !ownKey) allSelected = true;
    if (key === "Backspace" && allSelected) body = "";
  };
  const page: ProtocolPage = {
    sendTo: async <T>(
      method: string,
      params: Record<string, unknown> = {},
      sessionId?: string,
    ): Promise<T> => {
      if (method === "Input.dispatchKeyEvent" && params.type === "rawKeyDown") pressed(params.key);
      if (sessionId !== FRAME_SESSION) return {} as T;
      if (method === "DOM.focus") inputs.push("focus");
      if (method === "DOM.resolveNode") return { object: { objectId: "input" } } as T;
      if (method === "Runtime.evaluate") {
        await new Promise<void>((drawn) => {
          if (drawsIn !== Infinity) setTimeout(drawn, drawsIn);
        });
        nextFrame?.();
        nextFrame = undefined;
        return { result: { value: true } } as T;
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
  const commands = protocolCommands(page, state);
  /** Fills the editor, with time passing for as long as one wait for its frames may last. */
  const replace = async (text: string) => {
    const ended = commands.replaceEditor(IN_FRAME + 7, text, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(EDITOR_DRAWN_MS);
    return ended;
  };
  return { commands, replace, body: () => body, inputs };
}

const TEXT = "<table>\n  <tr></tr>\n</table>";

describe("a code editor in a frame from another site", () => {
  const unindent = (body: string) => body.replaceAll("  ", "");
  /** Two frames of a page that draws once a second, after the one in flight. */
  const LATE_MS = 3_000;

  it.each([
    ["at once", 0],
    ["late", LATE_MS],
  ])("is replaced once its own document has drawn the change, %s", async (_when, drawsIn) => {
    const { replace, body } = await framedEditor({ drawsIn });
    expect(await replace(TEXT)).toBe("replaced");
    expect(body()).toBe(TEXT);
  });

  it.each([
    ["at once", 0],
    ["late", LATE_MS],
  ])(
    "is never called replaced when its document changes the text in a next frame that comes %s",
    async (_when, drawsIn) => {
      const { replace, body } = await framedEditor({ drawsIn, inNextFrame: unindent });
      expect(await replace(TEXT)).toBe("unverified");
      expect(body()).toBe("<table>\n<tr></tr>\n</table>");
    },
  );

  it("is never called replaced when its document's frames never come", async () => {
    const { replace, body } = await framedEditor({ drawsIn: Infinity });
    expect(await replace(TEXT)).toBe("unverified");
    expect(body()).toBe(TEXT);
  });
});

describe("a code editor whose command was answered for at its bound", () => {
  // docs/task-browser.md, "Taking control": the page may be the captain's by then.
  it("takes no more focus, keys or text, though its page was still drawing", async () => {
    const { commands, body, inputs } = await framedEditor({ drawsIn: 8_000 });
    const command = new AbortController();
    const ended = commands
      .replaceEditor(IN_FRAME + 7, "One line", command.signal)
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(4_000);
    const before = [...inputs];
    const over = new Error("over");
    command.abort(over);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await ended).toBe(over);
    expect(inputs).toEqual(before);
    expect(body()).toBe("0\n0");
  });
});

describe("a code editor that leaves the copy to the browser", () => {
  it.each([TEXT, "One line", ""])("is read back from its input: %j", async (text) => {
    const { replace, body } = await framedEditor({ leavesCopy: true });
    expect(await replace(text)).toBe("replaced");
    expect(body()).toBe(text);
  });

  it("is never called replaced when only the caret's line was selected", async () => {
    const { replace, body } = await framedEditor({ leavesCopy: true, ownKey: true });
    expect(await replace(TEXT)).toBe("unverified");
    expect(body()).toBe(`${TEXT}<h1>Original body</h1>\n<p>Original footer</p>`);
  });
});

import type { HostPageEvents } from "@core/host";
import { expect, it } from "vitest";
import { AskGrants, type ProtocolPage, protocolCommands, protocolState } from "./pageProtocol";

/**
 * The part of an element the window shows is cut to the window as it is once
 * the browser has measured the element (`shownPart`), so a pointer never goes
 * where a window that just shrank no longer reaches. Found by the review of
 * the code editor fix for GitHub issue 2575. The browser is a stand-in, since
 * a real one resizes in the middle of a measurement only now and then.
 */
it("cuts an element's box to a window resized while it was measured", async () => {
  const page: ProtocolPage = {
    sendTo: async <T>(method: string): Promise<T> => {
      if (method !== "DOM.getContentQuads") return {} as T;
      state.size = { width: 400, height: 300 };
      return { quads: [[100, 100, 700, 100, 700, 500, 100, 500]] } as T;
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
  expect(await protocolCommands(page, state).box(7)).toEqual({
    x: 100,
    y: 100,
    width: 300,
    height: 200,
  });
});

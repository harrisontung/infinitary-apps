import { FILES_WAITING, type WaitingPage } from "@shared/filesWaiting";
import { afterEach, expect, it, vi } from "vitest";
import { PageWaiting } from "./pageWaiting";

// docs/card-authoring.md, "Files that wait elsewhere": a paired browser's page
// says what waits in its fields itself, never to a first mate from before the
// change, and takes its files with it as it closes or loads again.

const page: WaitingPage = { page: "tab-1", cards: [{ card: "card-1", pictures: 1, files: 0 }] };

afterEach(() => vi.unstubAllGlobals());

it.each([
  [[FILES_WAITING], [[page], [page], [], [page], []]],
  [[], []],
  [undefined, []],
])("says its list at each change and welcome to a first mate listing %j", (changes, expected) => {
  const target = new EventTarget();
  vi.stubGlobal("window", target);
  const said: WaitingPage[][] = [];
  const waiting = new PageWaiting(
    async (pages) => void said.push(pages),
    () => changes,
  );
  waiting.say(page);
  // The connection came back.
  waiting.connected();
  target.dispatchEvent(new Event("pagehide"));
  // The browser had only set the page aside.
  target.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  waiting.say({ ...page, cards: [] });
  expect(said).toEqual(expected);
});

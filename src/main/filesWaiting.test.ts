import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { expect, it } from "vitest";
import { FilesWaitingHere } from "./filesWaiting";
import { pageLeft } from "./pageLeft";

// docs/card-authoring.md, "Files that wait elsewhere": a page's files go with
// the page, so its counts leave the program's list however the page goes.

const page = (id: string, files: number) => ({
  page: id,
  cards: files > 0 ? [{ card: "card-1", pictures: 0, files }] : [],
});

it.each<[string, (window: WebContents) => void]>([
  ["its window closes", (window) => void window.emit("destroyed")],
  ["its program dies", (window) => void window.emit("render-process-gone")],
  ["the overlay's panel hides", pageLeft],
  [
    "it loads again",
    (window) =>
      void window.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false }),
  ],
])("drops a page's counts as %s, and keeps the other page's", (_how, goes) => {
  const said: number[] = [];
  const here = new FilesWaitingHere(() => said.push(here.all().length));
  const [first, second] = [new EventEmitter(), new EventEmitter()] as unknown as WebContents[];
  if (!first || !second) throw new Error("No windows");
  here.say(first, page("a", 1));
  here.say(second, page("b", 2));
  // A page's own link within itself, or a frame in a card, is no new load.
  first.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
  first.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
  expect(said).toEqual([1, 2]);
  goes(first);
  expect(here.all()).toEqual([page("b", 2)]);
  here.say(second, page("b", 0));
  expect(said).toEqual([1, 2, 1, 0]);
});

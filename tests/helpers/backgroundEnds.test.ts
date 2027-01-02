import { expect, it, onTestFinished } from "vitest";
import { background } from "../../src/core/background";
import {
  backgroundEnded,
  backgroundEndsWithTheCase,
  letGoOfEarlierWork,
  overlapsBackgroundWork,
} from "./backgroundEnds";
import { deferred } from "./deferred";

it("holds the end of a case until the work it started has ended", async () => {
  // Vitest runs these last in, first out: this one, registered first, runs after the wait.
  onTestFinished(() => expect(ended).toBe(true));
  backgroundEndsWithTheCase();
  let ended = false;
  const work = deferred<void>();
  background.start(
    "save",
    work.promise.then(() => {
      ended = true;
    }),
  );
  onTestFinished(() => void setTimeout(work.resolve, 20));
  expect(ended).toBe(false);
});

it("names work that never ends, and keeps no later case waiting for it", async () => {
  background.start("watch-a-folder", new Promise(() => {}));
  await expect(backgroundEnded(20)).rejects.toThrow("had not ended after 20 ms: watch-a-folder");
  await backgroundEnded(20);
  expect(background.running().some(({ name }) => name === "watch-a-folder")).toBe(true);
});

it("waits for nothing in a case that says it overlaps", async () => {
  overlapsBackgroundWork("the piece is still running on purpose");
  const work = deferred<void>();
  background.start("save", work.promise);
  await backgroundEnded(20);
  expect(background.running().some(({ name }) => name === "save")).toBe(true);
  work.resolve();
});

it("waits for none of the work an earlier file of the same worker left", async () => {
  background.start("watch-a-port", new Promise(() => {}));
  letGoOfEarlierWork();
  await expect(backgroundEnded(20)).resolves.toBeUndefined();
});

import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { describe, expect, it } from "vitest";
import { PageMoves } from "./pageMoves";

/**
 * Intent, INF-25436: in the built-in engine "the address policy judges every
 * top-level page before it shows". The page is a stand-in that keeps the
 * engine's rules: a load reads whether it goes past service workers once its
 * start was told and keeps that to its end, and a load a listener ends leaves
 * the page where it was. The engine itself is in
 * `tests/e2e/task-browser-page-moves.spec.ts`.
 */

const ADDRESSES = ["https://shop.example/", "https://bank.example/#part", "http://127.0.0.1:4000/"];

/** One load: where it starts, then where each answer sends it on to. */
type Load = readonly string[];

function page(allowed: ReadonlySet<string>) {
  const judged: string[] = [];
  const shown: string[] = [];
  const refusedAt: string[] = [];
  const started: Load[] = [];
  let bypass = false;
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    loadURL: async (url: string) => {
      started.push([url]);
    },
    debugger: {
      sendCommand: async (_method: string, params: { bypass: boolean }) => {
        bypass = params.bypass;
      },
    },
  });
  const moves = new PageMoves(contents as unknown as WebContents, (url) => {
    judged.push(url);
    return allowed.has(url);
  });
  /** The engine's own course of one load, and of any the host starts after it. */
  const load = async (course: Load): Promise<void> => {
    contents.emit("did-start-navigation", { isMainFrame: true, url: course[0] });
    const pastWorkers = bypass;
    for (const [at, url] of course.entries()) {
      if (at > 0) {
        let ended = false;
        const preventDefault = () => {
          ended = true;
        };
        contents.emit("will-redirect", { isMainFrame: true, url, preventDefault });
        if (ended) break;
      }
      // An engine may name the request without the fragment the load has.
      const answers = [url, url.replace("#part", "")].map((each) => moves.answerFor(each));
      if (pastWorkers && answers.every((each) => each === false)) {
        refusedAt.push(url);
        break;
      }
      if (at === course.length - 1) shown.push(url);
    }
    await new Promise(setImmediate);
    for (const next of started.splice(0)) await load(next);
  };
  return { load, moves, judged, shown, refusedAt };
}

/** Every load of up to three addresses. */
function* loads(): Generator<Load> {
  for (const first of ADDRESSES) {
    yield [first];
    for (const second of ADDRESSES) {
      yield [first, second];
      for (const third of ADDRESSES) yield [first, second, third];
    }
  }
}

describe("where a page's loads go", () => {
  it("no refused address shows, each one a load turns to is judged once, and the load ends at the first refused", async () => {
    const wrong: string[] = [];
    let ran = 0;
    for (let set = 0; set < 2 ** ADDRESSES.length; set++) {
      const allowed = new Set(ADDRESSES.filter((_, at) => set & (1 << at)));
      for (const before of loads())
        for (const after of loads()) {
          ran += 1;
          const { load, moves, judged, shown, refusedAt } = page(allowed);
          const expected = {
            judged: [] as string[],
            shown: [] as string[],
            refused: [] as string[],
          };
          for (const course of [before, after]) {
            await load(course);
            const stop = course.findIndex((url) => !allowed.has(url));
            expected.judged.push(...(stop < 0 ? course : course.slice(0, stop + 1)));
            if (stop < 0) expected.shown.push(course.at(-1) ?? "");
            else expected.refused.push(course[stop] ?? "");
          }
          const got = JSON.stringify({ judged, shown, refused: refusedAt });
          if (got !== JSON.stringify(expected) || moves.betweenLoads)
            wrong.push(`${before.join(" > ")} then ${after.join(" > ")}: ${got}`);
        }
    }
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(ran).toBe(8 * 39 * 39);
  });
});

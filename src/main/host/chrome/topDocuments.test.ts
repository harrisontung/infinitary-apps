import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TopDocuments } from "./topDocuments";

/**
 * Intent, INF-25436: in Chrome and Edge "the address policy judges every
 * top-level page before it shows". Chrome is a
 * stand-in that keeps its own order: each address of a load is paused or only
 * told of, and the answer is told before the document is shown. Chrome itself
 * is in `chromeEngine.pageMoves.integration.test.ts`.
 */

const TOP = "top";
const ADDRESSES = ["https://shop.example/", "https://bank.example/"];

/** One address of a load, and who answers it: Chrome itself when it has the page ready. */
type Turn = { url: string; by: "the site" | "its worker" | "Chrome" };
type Load = readonly Turn[];

const TURNS: Turn[] = ADDRESSES.flatMap((url) => [
  { url, by: "the site" },
  { url, by: "its worker" },
]);
const LOADS: Load[] = [
  ...TURNS.map((turn) => [turn]),
  ...ADDRESSES.map((url): Load => [{ url, by: "Chrome" }]),
  ...TURNS.flatMap((first) => TURNS.map((second) => [first, second])),
];

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** Lets every answer already given reach whoever waits for it. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 12; turn++) await Promise.resolve();
};

function chrome(allowed: ReadonlySet<string>) {
  const judged: string[] = [];
  let shown = "nothing";
  let loads = 0;
  let bypass = false;
  let asked: string | undefined;
  let draws: (() => void) | undefined;
  let freed = 0;
  const tops = new TopDocuments(
    TOP,
    (url) => {
      judged.push(url);
      return allowed.has(url);
    },
    (async (method: string, params: Record<string, unknown> = {}) => {
      if (method === "Network.setBypassServiceWorker") bypass = params.bypass === true;
      if (method === "Page.navigate") asked = String(params.url);
      if (method === "Runtime.evaluate") await new Promise<void>((done) => (draws = done));
      return {};
    }) as never,
    () => {
      freed += 1;
    },
  );
  /** Chrome's own course of one load, then of the one the host asked for meanwhile. */
  const load = (course: Load): void => {
    const id = `load-${++loads}`;
    const past = bypass;
    const told = { type: "Document", frameId: TOP, requestId: id };
    for (const [at, { url, by }] of course.entries()) {
      const last = at === course.length - 1;
      if (by === "Chrome") {
        if (tops.shows(id, url, false)) shown = url;
        break;
      }
      const answered = by === "its worker" && !past;
      if (!answered && !tops.request(id, url)) {
        if (tops.shows(id, url, true)) shown = `error at ${url}`;
        break;
      }
      if (last) {
        tops.onEvent("Network.responseReceived", { ...told, response: { url } });
        if (tops.shows(id, url, false)) shown = url;
      } else
        tops.onEvent("Network.requestWillBeSent", {
          ...told,
          redirectResponse: { url, fromServiceWorker: answered },
        });
    }
    const next = asked;
    asked = undefined;
    if (next) load([{ url: next, by: "its worker" }]);
  };
  return {
    load,
    tops,
    judged,
    shown: () => shown,
    bypass: () => bypass,
    freed: () => freed,
    draw: async () => {
      draws?.();
      await settled();
    },
  };
}

describe("the documents a Chrome page's top frame loads", () => {
  it("no refused one shows, each address is judged once, and the page rests at the first refused", async () => {
    const wrong: string[] = [];
    let ran = 0;
    for (let set = 0; set < 2 ** ADDRESSES.length; set++) {
      const allowed = new Set(ADDRESSES.filter((_, at) => set & (1 << at)));
      for (const before of LOADS)
        for (const after of LOADS) {
          ran += 1;
          const page = chrome(allowed);
          let refused = "";
          for (const course of [before, after]) {
            page.load(course);
            const stop = course.findIndex(({ url }) => !allowed.has(url));
            const turns = stop < 0 ? course : course.slice(0, stop + 1);
            const asked = page.judged.splice(0);
            // A redirect to the address it left needs no second answer.
            const each = new Set(turns.map(({ url }) => url));
            if ([...new Set(asked)].join() !== [...each].join() || asked.length > turns.length)
              wrong.push(`${asked.join()} judged for ${[...each].join()}`);
            const rests = turns.at(-1)?.url ?? "";
            const reaches = stop < 0 ? rests : `error at ${rests}`;
            if (page.shown() !== reaches) wrong.push(`${page.shown()} for ${reaches}`);
            const gives = ADDRESSES.filter((url) => page.tops.givesFile(`${url}file`));
            if (page.tops.held && gives.length) wrong.push(`${gives.join()} gives while held`);
            // An address refused as it is asked for answers nothing.
            if (stop >= 0 && course[stop]?.by !== "the site") refused = rests;
            await page.draw();
            if (page.tops.held || page.bypass()) wrong.push(`held after ${reaches}`);
            for (const url of ADDRESSES)
              if (page.tops.givesFile(`${url}file`) === (url === refused))
                wrong.push(`${url} after ${reaches}`);
          }
        }
    }
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(ran).toBe(4 * LOADS.length ** 2);
  });

  it("a command waits out a refused document, and one answered across it fails unless it is an input", async () => {
    const page = chrome(new Set());
    const { tops } = page;
    let answers = (): void => undefined;
    const slow = (): Promise<string> =>
      new Promise((done) => {
        answers = () => done("the document's words");
      });
    const read = tops.command("Runtime.evaluate", slow).catch((error: Error) => error.message);
    const readAnswers = answers;
    const press = tops.command("Input.dispatchMouseEvent", slow);
    const pressAnswers = answers;
    page.load([{ url: "https://bank.example/", by: "its worker" }]);
    readAnswers();
    pressAnswers();
    expect(await read).toBe("the page moved on");
    expect(await press).toBe("the document's words");

    const sent: string[] = [];
    const later = tops.command("Runtime.evaluate", async () => sent.push("later"));
    await settled();
    expect(tops.held).toBe(true);
    expect(sent).toEqual([]);
    await page.draw();
    await later;
    expect(sent).toEqual(["later"]);
    expect(page.freed()).toBe(1);
  });

  it("a refused document's own site gives no file until the policy allows an address there", async () => {
    const [shop, bank] = ["https://shop.example/", "https://bank.example/"];
    const allowed = new Set([shop, `${bank}file`]);
    const page = chrome(allowed);
    const given = (): string[] =>
      [`${bank}file`, `blob:${bank}1`, `${shop}file`, `blob:${shop}1`, "data:,a"].filter((url) =>
        page.tops.givesFile(url),
      );
    page.load([{ url: bank, by: "its worker" }]);
    // The refused document asks for its own file, whose address is allowed.
    expect(page.tops.request("its own file", `${bank}file`)).toBe(true);
    expect(given()).toEqual([]);
    await page.draw();
    const others = [`${shop}file`, `blob:${shop}1`, "data:,a"];
    expect(given()).toEqual(others);
    page.load([{ url: shop, by: "the site" }]);
    expect(given()).toEqual(others);
    allowed.add(bank);
    page.load([{ url: bank, by: "the site" }]);
    expect(given()).toEqual([`${bank}file`, `blob:${bank}1`, ...others]);
  });

  it("what a refused document moves itself on to stays held, and the wait ends with the page", async () => {
    const { tops } = chrome(new Set());
    tops.onEvent("Network.responseReceived", {
      type: "Document",
      frameId: TOP,
      requestId: "a",
      response: { url: "https://bank.example/" },
    });
    expect(tops.shows("a", "https://bank.example/", false)).toBe(false);
    expect(tops.shows("written by it", "blob:https://bank.example/1", false)).toBe(false);
    expect(tops.held).toBe(true);
    expect(tops.tells("Runtime.consoleAPICalled")).toBe(false);
    expect(tops.tells("Page.frameNavigated")).toBe(true);
    const late = tops.ready().catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await late).toBe("the page is at a refused address");
    const waits = tops.ready();
    tops.close();
    await waits;
  });
});

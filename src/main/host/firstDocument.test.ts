import { EventEmitter } from "node:events";
import type { BrowserWindow, OnBeforeRequestListenerDetails, WebContents } from "electron";
import { describe, expect, it } from "vitest";
import { answerRequest, holdFirstDocument } from "./firstDocument";
import { OpeningWindows } from "./openingWindows";
import { PageMoves } from "./pageMoves";

/**
 * Intent, INF-25288: in the built-in engine "a page opened in a new window
 * never runs its scripts before the page guard is in it". A window's first
 * document arrives only after its request goes on, so the request goes on
 * once the guard is in, never before, and never for a window that is gone.
 * The address policy hears every address the load asks for, once: a site's
 * service worker may send the load elsewhere before the site hears of it.
 * The engine starts the load, asks about its request, tells the session's
 * service workers and ends the guard's wait as separate events, so every
 * order of them runs through the host's own hold. The window is a stand-in
 * with Electron's own events; the engine itself is in
 * `tests/e2e/task-browser-opened-window.spec.ts`.
 */

const WORKERS = "ServiceWorker.workerRegistrationUpdated";
const ADDRESSES = [
  { url: "https://pay.example/check", worker: false },
  { url: "https://pay.example/app/check", worker: true },
] as const;
const ENDINGS = ["guarded", "closed", "process gone"] as const;
const METHODS = ["GET", "POST"] as const;
/** Where the site, or its service worker before the site is asked, sends the load on to; a worker covers it too. */
const NEXT = "https://bank.example/";
const SENDERS = ["the site", "its worker"] as const;
type Step = "load starts" | "request" | "workers told" | "wait ends";

function openedWindow(judge: (url: string) => boolean) {
  const sent: string[] = [];
  const loads: string[] = [];
  let destroyed = false;
  let reloads = 0;
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => destroyed,
    reload: () => {
      reloads += 1;
    },
    loadURL: async (url: string) => {
      loads.push(url);
    },
    debugger: Object.assign(new EventEmitter(), {
      sendCommand: async (method: string, params?: { bypass?: boolean }) => {
        sent.push(params?.bypass === undefined ? method : `${method} ${params.bypass}`);
      },
    }),
  });
  const win = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: () => destroyed,
    destroy: () => {
      destroyed = true;
      win.emit("closed");
    },
  });
  const moves = new PageMoves(contents as unknown as WebContents, judge);
  return {
    win: win as unknown as BrowserWindow,
    contents: contents as unknown as WebContents,
    moves,
    sent,
    loads,
    reloads: () => reloads,
    starts: (url: string) => contents.emit("did-start-navigation", { isMainFrame: true, url }),
    /** Whether the load goes on to where the site or its worker sends it. */
    sentOn: (url: string) => {
      let goesOn = true;
      const preventDefault = () => {
        goesOn = false;
      };
      contents.emit("will-redirect", { isMainFrame: true, url, preventDefault });
      return goesOn;
    },
    tellsWorkers: () => {
      const registrations = [
        { scopeURL: "https://pay.example/app/", isDeleted: false },
        { scopeURL: NEXT, isDeleted: false },
        { scopeURL: "https://pay.example/check", isDeleted: true },
      ];
      contents.debugger.emit("message", {}, WORKERS, { registrations });
    },
  };
}

const settled = async () => {
  for (let turn = 0; turn < 12; turn++) await Promise.resolve();
};

/** Every order of the four events in which a load starts before its request comes. */
function* orders(left: readonly Step[]): Generator<Step[]> {
  if (left.length === 0) yield [];
  for (const step of left)
    if (step !== "request" || !left.includes("load starts"))
      for (const rest of orders(left.filter((each) => each !== step))) yield [step, ...rest];
}

type Case = {
  order: Step[];
  ending: (typeof ENDINGS)[number];
  method: (typeof METHODS)[number];
  address: (typeof ADDRESSES)[number];
  sender: (typeof SENDERS)[number];
  nextAllowed: boolean;
};

/** Runs one case, and answers the first step after which the request was on the wrong side of the rule. */
async function wrongIn({
  order,
  ending,
  method,
  address,
  sender,
  nextAllowed,
}: Case): Promise<string | undefined> {
  const judged: string[] = [];
  const judge = (url: string) => {
    judged.push(url);
    return url !== NEXT || nextAllowed;
  };
  const opened = openedWindow(judge);
  const { win, contents, moves, sent, loads, reloads, starts, sentOn, tellsWorkers } = opened;
  const windows = new OpeningWindows();
  const request = (url: string) => {
    let answer = "waits";
    const details = { url, method, resourceType: "mainFrame", webContents: contents };
    const allow = () => judge(url);
    answerRequest(details as OnBeforeRequestListenerDetails, allow, ({ cancel }) => {
      answer = cancel ? "stopped" : "goes on";
    });
    return () => answer;
  };

  windows.opened(win);
  const guarding = windows.guardOf(win);
  if (!guarding) return "the window is not being opened";
  holdFirstDocument(contents, moves, guarding);
  let answer = () => "not asked";
  const done = new Set<Step>();
  let startedHeld = false;
  for (const step of order) {
    done.add(step);
    if (step === "load starts") {
      startedHeld = !done.has("wait ends");
      starts(address.url);
    } else if (step === "request") answer = request(address.url);
    else if (step === "workers told") tellsWorkers();
    else if (ending === "guarded") windows.guarded(win);
    else if (ending === "closed") win.destroy();
    else win.webContents.emit("render-process-gone");
    await settled();

    // A load that went past the site's workers waits to hear whether one answers its address.
    const pastWorkers = startedHeld && method === "GET";
    const expected = !done.has("request")
      ? "not asked"
      : !done.has("wait ends")
        ? "waits"
        : ending !== "guarded"
          ? "stopped"
          : pastWorkers && !done.has("workers told")
            ? "waits"
            : pastWorkers && address.worker
              ? "stopped"
              : "goes on";
    const repeats = expected === "stopped" && ending === "guarded" ? 1 : 0;
    const got = `${answer()}, ${reloads()} repeats`;
    if (got !== `${expected}, ${repeats} repeats`)
      return `${got} after "${step}", not ${expected}, ${repeats} repeats`;
  }
  const bypasses = sent.filter((each) => each.startsWith("Network.setBypass"));
  const set = ["Network.setBypassServiceWorker true"];
  const unset = ending === "guarded" ? ["Network.setBypassServiceWorker false"] : [];
  if (bypasses.join() !== [...set, ...unset].join()) return `sent ${bypasses.join(", ")}`;
  if (ending !== "guarded") return undefined;
  if (reloads() > 0) {
    starts(address.url);
    if (sender === "the site") {
      const again = request(address.url);
      await settled();
      if (again() !== "goes on") return `the repeated load ${again()}`;
    }
  }
  if (sentOn(NEXT) !== nextAllowed) return "where the load is sent on to was not judged first";
  if (!nextAllowed) {
    await new Promise(setImmediate);
    if (loads.join() !== NEXT) return `a refused address was loaded as ${loads.join(", ")}`;
    starts(NEXT);
  }
  const next = request(NEXT);
  await settled();
  if (next() !== (nextAllowed ? "goes on" : "stopped") || reloads() > 1)
    return `where the load is sent on to ${next()}`;
  const once = [address.url, NEXT];
  return judged.join() === once.join() ? undefined : `the policy heard ${judged.join(", ")}`;
}

describe("the first document of a window a page opened", () => {
  it("goes on exactly when the window's guard is in, in every order of its load, its request, the workers and the wait's end", async () => {
    let ran = 0;
    const failures: string[] = [];
    for (const order of orders(["load starts", "request", "workers told", "wait ends"]))
      for (const ending of ENDINGS)
        for (const method of METHODS)
          for (const address of ADDRESSES)
            for (const sender of SENDERS)
              for (const nextAllowed of [true, false]) {
                ran += 1;
                const example = { order, ending, method, address, sender, nextAllowed };
                const wrong = await wrongIn(example);
                if (wrong) failures.push(`${JSON.stringify(example)}: ${wrong}`);
              }
    expect(failures.slice(0, 3)).toEqual([]);
    expect(ran).toBe(576);
  });

  it("is stopped at once when the policy refuses its address, and a browser's first page is never held", () => {
    const { win, contents, moves } = openedWindow(() => true);
    const windows = new OpeningWindows();
    const answers: boolean[] = [];
    const ask = (allow: boolean) =>
      answerRequest(
        {
          url: NEXT,
          resourceType: "mainFrame",
          webContents: contents,
        } as OnBeforeRequestListenerDetails,
        () => allow,
        ({ cancel }) => answers.push(!cancel),
      );
    ask(true);
    windows.opened(win);
    const guarding = windows.guardOf(win);
    if (guarding) holdFirstDocument(contents, moves, guarding);
    ask(false);
    expect(answers).toEqual([true, false]);
  });
});

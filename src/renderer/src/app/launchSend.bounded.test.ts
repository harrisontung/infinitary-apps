import type { ThisMac } from "@shared/devices";
import { LOST_ANSWER, OUT_OF_REACH } from "@shared/lostAnswer";
import { afterEach, expect, it, vi } from "vitest";
import { mainInputHeld } from "./composer";
import { useShellStore } from "./store";
import { resetShell } from "./storeTestKit";

/**
 * A message sent at launch (docs/composer.md, "At launch").
 *
 * Rule: words sent with Enter before the first mate is ready go exactly once,
 * once it is ready, whatever was refused, dropped or read again meanwhile;
 * where first-run setup is up they never go, and stay in the box. Words typed
 * after that wait for an Enter of their own.
 *
 * Bounded check: the window's real store on the first mate's own computer, in
 * every order of five of the steps below, with setup up or not, and then a
 * first mate that welcomes the window and answers, and a read again over words
 * typed since.
 * Not reached: a send the first mate refuses, and the real link.
 */

const STEPS = ["enter", "refused", "lost", "answered", "reads-again", "link-back"] as const;
type Step = (typeof STEPS)[number];
const LENGTH = 5;
const WORDS = "Fix the login page";

afterEach(() => {
  vi.unstubAllGlobals();
  resetShell();
});

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A rejection as Electron hands it to the page. */
const rejected = (name: string) =>
  new Error(`Error invoking remote method 'inf:app:first-run': ${name}: nothing was sent.`);

async function launch(steps: readonly Step[], gateOpen: boolean) {
  resetShell();
  const reads: { resolve: (view: unknown) => void; reject: (error: Error) => void }[] = [];
  const send = vi.fn(async (_turn: unknown) => ({ ok: true }));
  vi.stubGlobal("window", {
    infinitary: {
      app: {
        firstRun: () =>
          new Promise((resolve, reject) => {
            reads.push({ resolve, reject });
          }),
        fence: async () => {},
      },
      conversation: {
        send,
        lastTurn: async () => null,
        state: async () => ({ busy: false, turn: null }),
      },
    },
  });
  const state = useShellStore.getState;
  let mac = { role: "home", left: null, byCommand: true, caughtUp: 0, linkBack: 0 };
  const say = (change: Partial<typeof mac>) => {
    mac = { ...mac, ...change };
    state().applyThisMac(mac as ThisMac);
  };
  say({});
  void state().loadFirstRun();
  useShellStore.setState({ inputText: WORDS });
  let pressed = false;
  let setupUp = gateOpen;
  const answer = () =>
    reads
      .shift()
      ?.resolve({ welcomedAt: null, firstTurnAt: null, gateOpen: setupUp, untouched: false });
  const take: Record<Step, () => void> = {
    enter: () => {
      // The held box takes no key.
      if (mainInputHeld(state())) return;
      pressed = true;
      state().submit();
    },
    refused: () => reads.shift()?.reject(rejected(OUT_OF_REACH)),
    lost: () => reads.shift()?.reject(rejected(LOST_ANSWER)),
    answered: answer,
    "reads-again": () => say({ caughtUp: mac.caughtUp + 1 }),
    "link-back": () => say({ linkBack: mac.linkBack + 1 }),
  };
  for (const step of steps) {
    take[step]();
    await settle();
  }
  // The first mate is there: its link is back, and it answers whatever was asked.
  take["link-back"]();
  await settle();
  const answerAll = async () => {
    while (reads.length > 0) {
      answer();
      await settle();
    }
  };
  await answerAll();
  const box = state().inputText;
  // Setup is over, and the window reads again over words no Enter followed.
  setupUp = false;
  useShellStore.setState({ inputText: "Half a thought" });
  take["reads-again"]();
  await settle();
  await answerAll();
  return { pressed, sent: send.mock.calls.map(([turn]) => turn), box };
}

it("sends a message pressed at launch exactly once, or never where setup is up, in every order", async () => {
  const broken: string[] = [];
  let cases = 0;
  for (let at = 0; at < STEPS.length ** LENGTH; at++) {
    const steps = Array.from(
      { length: LENGTH },
      (_, place) => STEPS[Math.floor(at / STEPS.length ** place) % STEPS.length] as Step,
    );
    for (const gateOpen of [false, true]) {
      cases++;
      const { pressed, sent, box } = await launch(steps, gateOpen);
      const goes = pressed && !gateOpen;
      if (sent.join() !== (goes ? WORDS : "") || box !== (goes ? "" : WORDS))
        broken.push(`${steps.join(", ")}${gateOpen ? " (setup up)" : ""}: sent ${sent.length}`);
    }
  }
  expect(cases).toBe(15_552);
  expect(broken.slice(0, 5)).toEqual([]);
}, 120_000);

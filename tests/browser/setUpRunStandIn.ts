import type { FirstMatesView } from "@shared/firstMates";
import type { HomeAtAnswer, HomeAtOptions } from "@shared/homeAt";
import type { JoinAtAnswer } from "@shared/joinByAddress";
import type { SetUpRun } from "@shared/setUpRun";
import { userEvent } from "vitest/browser";
import { type SetUpEngine, SetUpRuns } from "../../src/main/setUpRun";
import type { Answers, FakeBridge } from "./bridge";
import { shown } from "./devicesTab";

/**
 * The setup of a first mate on another computer as the shell runs it
 * (docs/first-launch.md, "Setting it up from here"): the shell's own run
 * (`src/main/setUpRun.ts`) behind the window's channels, over a sign-in
 * whose every answer the test gives. `asked` is what the run asked of it.
 */
export function setUpRunStandIn(engine: {
  homeAt: (address: string, options: HomeAtOptions) => Promise<HomeAtAnswer>;
  ask: () => Promise<JoinAtAnswer>;
  join: SetUpEngine["join"];
}) {
  const asked = {
    homeAt: [] as [string, HomeAtOptions][],
    cancelled: [] as string[],
    joinAt: [] as string[],
    joins: 0,
  };
  const ready: SetUpRun[] = [];
  let bridge: FakeBridge | null = null;
  // A computer out of reach holds each dial until it gives up, past the time the run keeps trying.
  let dialed = 0;
  const runs = new SetUpRuns({
    engine: () => ({
      homeAt: (address, options) => {
        asked.homeAt.push([address, options]);
        return engine.homeAt(address, options);
      },
      cancelHomeAt: (address) => asked.cancelled.push(address),
      ask: (address) => {
        asked.joinAt.push(address);
        return engine.ask();
      },
      join: () => {
        asked.joins += 1;
        dialed += 60_000;
        return engine.join();
      },
    }),
    nameOfHome: () => null,
    changed: (run) => bridge?.push("inf:devices:set-up", run),
    ready: (run) => ready.push(run),
    focused: () => true,
    now: () => Date.now() + dialed,
  });
  const answers: Answers = {
    "inf:devices:set-up-run": () => runs.read(),
    "inf:devices:set-up-do": (ask) => ({ ok: runs.ask(ask) }),
  };
  return {
    asked,
    runs,
    /** Each first mate the shell would notify of, as no window drew its setup. */
    ready,
    answers,
    /** Its progress is drawn in this bridge's window. */
    drawsIn: (drawn: FakeBridge) => {
      bridge = drawn;
    },
  };
}

/** A window on this computer's own first mate, the only one kept, which sets others up. */
export const ONE_FIRST_MATE: FirstMatesView = {
  shown: "own",
  rows: [
    {
      id: "own",
      name: "Mac mini",
      own: true,
      reach: "shown",
      runsWork: false,
      listedAsWork: false,
    },
  ],
  joinsByAddress: true,
  setsUp: true,
  keeps: true,
};

/** Opens the menu at the top; its line for a setup, with what it says of one under way. */
export async function setUpItem(): Promise<HTMLElement> {
  await userEvent.click(await shown("[data-first-mate-switcher]"));
  return shown('[role="menu"] [data-menu-item="first-mate-set-up"]');
}

import { describe, expect, it } from "vitest";
import { orderedStore } from "./orderedStore";
import { CLOSED_GROUPS_KEY, closedGroupsOf } from "./rows";

type Group = "working" | "queued";

/**
 * The panel and the app's store as two ends of an ordered line: requests
 * reach the store in the order sent, and its answers and change notices
 * reach the panel in the order made.
 */
function line() {
  let stored: string[] | undefined;
  const toStore: (() => void)[] = [];
  const toPanel: (() => void)[] = [];
  const ordered = orderedStore({
    get: () =>
      new Promise((resolve) => {
        toStore.push(() => {
          const value = stored;
          toPanel.push(() => resolve(value));
        });
      }),
    set: (_key, value) => {
      toStore.push(() => {
        stored = value as string[];
        toPanel.push(() => {
          void ordered.load(CLOSED_GROUPS_KEY, (read) => {
            shown = new Set(closedGroupsOf(read));
          });
        });
      });
      return Promise.resolve();
    },
  });
  let shown = new Set<string>();
  return {
    toStore,
    toPanel,
    press(group: Group) {
      const next = new Set(shown);
      if (!next.delete(group)) next.add(group);
      shown = next;
      void ordered.save(CLOSED_GROUPS_KEY, [...next]);
    },
    shown: () => [...shown].sort(),
    stored: () => [...closedGroupsOf(stored)].sort(),
  };
}

type Step = "press" | "store" | "panel";

/** Runs one order of steps, checking after each that no press was undone. */
async function run(presses: readonly Group[], steps: readonly Step[]) {
  const at = line();
  const folded = new Set<Group>();
  let pressed = 0;
  for (const step of steps) {
    if (step === "press") {
      const group = presses[pressed++] as Group;
      if (!folded.delete(group)) folded.add(group);
      at.press(group);
    } else (step === "store" ? at.toStore : at.toPanel).shift()?.();
    await Promise.resolve();
    expect(at.shown(), `${presses} after ${steps}`).toEqual([...folded].sort());
  }
  const next: Step[] = [];
  if (pressed < presses.length) next.push("press");
  if (at.toStore.length > 0) next.push("store");
  if (at.toPanel.length > 0) next.push("panel");
  return { at, folded: [...folded].sort(), next };
}

// Pull request 3037: headers pressed quickly must keep every fold.
describe("folds pressed while the store's answers are on their way", () => {
  it("are never undone, and are the ones saved: every order of 3 presses, saves, notices and reads", async () => {
    const both: readonly Group[] = ["working", "queued"];
    let orders = 0;
    const walk = async (presses: readonly Group[], steps: readonly Step[]): Promise<void> => {
      const { at, folded, next } = await run(presses, steps);
      if (next.length === 0) {
        expect(at.stored()).toEqual(folded);
        orders += 1;
        return;
      }
      for (const step of next) await walk(presses, [...steps, step]);
    };
    for (const a of both) for (const b of both) for (const c of both) await walk([a, b, c], []);
    expect(orders).toBeGreaterThan(0);
  }, 120_000);
});

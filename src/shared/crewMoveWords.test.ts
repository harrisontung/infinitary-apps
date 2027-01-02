import { describe, expect, it } from "vitest";
import { crewMoveWords } from "./crewMoveWords";
import { HERE } from "./deviceNames";
import type { TaskView } from "./tasks";

type Moving = Pick<TaskView, "crewMove" | "computerMove">;
const moving = (state: "waiting" | "moving", to: string): Moving => ({
  crewMove: { from: "studio", to: "mini", state },
  computerMove: { from: "Studio", to, state, waitingFor: [] },
});

describe("where a crewmate is moving (docs/crew-orbits.md)", () => {
  it("names the computer it waits to move to, then moves to", () => {
    expect(crewMoveWords(moving("waiting", "Mac mini"), null)).toBe("waiting to move to Mac mini");
    expect(crewMoveWords(moving("moving", "Mac mini"), null)).toBe("moving to Mac mini");
  });

  it("calls the first mate's own computer this computer there, and by its name in a window on another", () => {
    expect(crewMoveWords(moving("moving", HERE.this), null)).toBe("moving to this computer");
    expect(crewMoveWords(moving("moving", HERE.this), "Mac mini")).toBe("moving to Mac mini");
  });

  it("says nothing with no move, or for one a home from before names without its ends", () => {
    expect(crewMoveWords({}, null)).toBeUndefined();
    const { computerMove } = moving("moving", "Mac mini");
    expect(crewMoveWords({ computerMove } as Moving, null)).toBeUndefined();
  });
});

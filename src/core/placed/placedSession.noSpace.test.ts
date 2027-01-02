import { describe, expect, it } from "vitest";
import { fakeCrewTimersEachTest } from "../../../tests/helpers/crewHarness";
import { idleLadderHarness, settle } from "../../../tests/helpers/idleLadderHarness";
import { PI_CONTROL_PROFILE } from "../pi/controlProfile";
import { PlacedSession, type PlacedSessionLink } from "./placedSession";

// Outside issue #2718, for a crewmate on another computer: that computer's full disk ends the
// turn, and only the error's words come home. The task must stay open, as it does for one here.

fakeCrewTimersEachTest();

const REFUSED = "ENOSPC: no space left on device, write";

/** What the home's prompt is refused with once the other computer has answered it. */
async function refusedThere(answer: "its turn's end" | "the prompt itself"): Promise<Error> {
  const link: PlacedSessionLink = {
    task: "t-1",
    backend: "pi",
    recordDir: "/tmp/t-1",
    callbacks: undefined,
    order: async () => {
      if (answer === "the prompt itself") throw new Error(REFUSED);
      return { turn: 1 } as never;
    },
    inReach: () => true,
    takesIdleLetGo: () => true,
    takesFirstSteer: () => false,
    takesBackgroundCommands: () => false,
    copy: async () => {},
    interrupted: () => "interrupted",
    unheard: () => "unheard",
    released: () => {},
  };
  const there = new PlacedSession(link, PI_CONTROL_PROFILE, {
    sessionId: "0f3a2c1e-5b6d-4e7f-8a9b-0c1d2e3f4a5b",
    backend: "pi",
    controlProfile: PI_CONTROL_PROFILE,
    streaming: false,
  });
  const refusal = there.prompt("Run the suite.", undefined, "prompt:suite").then(
    () => new Error("The prompt was taken."),
    (error: Error) => error,
  );
  if (answer === "its turn's end") {
    await there.take({ type: "turn_started", turn: 1, orderId: "prompt:suite" });
    await there.take({
      type: "turn_ended",
      turn: 1,
      outcome: "failed",
      error: REFUSED,
      orderId: "prompt:suite",
      undelivered: [],
    });
  }
  return refusal;
}

describe("a turn another computer's full disk refused", () => {
  const { stopped } = idleLadderHarness();

  it.each(["its turn's end", "the prompt itself"] as const)(
    "leaves the task open and its message waiting when %s says so",
    async (answer) => {
      const { supervisor, crewmate, taskId, tasks, inbox } = await stopped();
      await supervisor.steer.steerCrewmate(taskId, "check the hinge before the latch");
      await settle();
      crewmate.failPrompt(await refusedThere(answer));
      await settle();
      expect(tasks.get(taskId)).toMatchObject({ status: "active", activity: "interrupted" });
      expect(inbox.allFor(taskId)).toMatchObject([{ deliveredAt: null, attempts: 1 }]);
    },
  );
});

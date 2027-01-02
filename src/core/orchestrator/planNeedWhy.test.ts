/**
 * A plan part's merged need says why (INF-8804's plan, which the captain
 * approved): planners marked needs merged when the part needed only the
 * other part's code, which its approved version already holds, so parts
 * waited for merges nothing outside their working copy needed. A new card's
 * merged need must say what must see the merge; a chain saved before that
 * was asked for still files as it was (docs/task-graph.md, "An approved
 * plan's chain"; docs/saved-data-compatibility.md).
 */
import { describe, expect, it } from "vitest";
import { fakeCrewTimersEachTest, tick } from "../../../tests/helpers/crewHarness";
import {
  GOOGLE_REQUEST,
  GUARD,
  plannerWithPlanCard,
  SIGN_IN,
} from "../../../tests/helpers/planCards";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";

const SIGN_IN_ON_GUARD_MERGE = {
  ...SIGN_IN,
  needs: [
    { on: "google-request", moment: "approved" as const },
    { on: "guard", moment: "merged" as const },
  ],
};

describe("a plan part's merged need", () => {
  fakeCrewTimersEachTest();

  it("refuses a new plan card whose merged need gives no why, naming what approved gives, and keeps nothing", async () => {
    const h = await plannerWithPlanCard();
    const kept = h.tasks.get(h.taskId)?.delivery?.requiredActionOffer;
    const refused = h.planCard({
      parts: [GUARD, SIGN_IN_ON_GUARD_MERGE],
      required_actions: [GOOGLE_REQUEST],
    });
    await expect(refused).rejects.toThrow("part sign-in needs guard merged without a why");
    await expect(refused).rejects.toThrow(
      "Approved, the default, covers a need on that work's code, files or generated output",
    );
    expect(h.tasks.get(h.taskId)?.delivery?.requiredActionOffer).toEqual(kept);
  });

  it("refuses an approval's change that gives a merged need without a why, and files nothing", async () => {
    const h = await plannerWithPlanCard({
      parts: [GUARD, { ...SIGN_IN, needs: [{ on: "google-request" }, { on: "guard" }] }],
      required_actions: [GOOGLE_REQUEST],
    });
    h.supervisor.cardActions.act(h.plan.id, "approve");
    await tick();
    const before = h.tasks.list().length;
    const refused = h.supervisor.startPlan(h.taskId, {
      changes: [{ id: "sign-in", needs: [{ on: "guard", moment: "merged" }] }],
    });
    expect(refused).toEqual({
      refused: expect.stringContaining("part sign-in needs guard merged without a why"),
    });
    expect(h.tasks.list()).toHaveLength(before);
  });

  // docs/saved-data-compatibility.md, "Plan needs saved without a why".
  it("files a chain saved before a why was asked for, its merged need still waiting for the merge", async () => {
    const h = await plannerWithPlanCard({
      parts: [GUARD, { ...SIGN_IN, needs: [{ on: "google-request" }, { on: "guard" }] }],
      required_actions: [GOOGLE_REQUEST],
    });
    const offer = h.tasks.get(h.taskId)?.delivery?.requiredActionOffer;
    if (!offer?.chain) throw new Error("the plan kept no chain");
    // The chain as a build before this change saved it: a merged need with no why.
    seedDelivery(h.tasks, h.taskId, {
      requiredActionOffer: {
        ...offer,
        chain: { ...offer.chain, parts: [GUARD, SIGN_IN_ON_GUARD_MERGE] },
      },
    });
    h.supervisor.cardActions.act(h.plan.id, "approve");
    await tick();
    const started = h.supervisor.startPlan(h.taskId);
    if ("refused" in started) throw new Error(started.refused);
    const guard = h.tasks.list().find((row) => row.title === GUARD.title);
    const signIn = h.tasks.list().find((row) => row.title === SIGN_IN.title);
    expect(signIn?.shape?.needs_merge).toEqual([guard?.key]);
  });
});

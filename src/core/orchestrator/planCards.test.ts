/**
 * What a plan card keeps when the app draws its buttons in place of its
 * planner's (docs/delivery-rigor.md, "A plan card's buttons"): the captain's
 * approved plan had open cards "redrawn once, keeping picks, place and
 * version", so settings picked on the older approval stay picked, and the
 * redraw is no news while a question revised into a plan is. Beside it, what
 * the approval says of steps that wait on an answer, and which cards still
 * owe each button its line.
 */
import type { Card } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { asksTheSame } from "@shared/quietRevision";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  reboot,
  tick,
} from "../../../tests/helpers/crewHarness";
import { GOOGLE_REQUEST, GUARD, plannerWithPlanCard } from "../../../tests/helpers/planCards";
import { cardChanges } from "./cardChanges";
import { planCardActions } from "./planCards";

fakeCrewTimersEachTest();

const PICKS = { priority: "urgent" as const };
/** A plan card's buttons as its planner named them, before the app drew its own. */
const OLDER: Card["actions"] = [
  { id: "abandon", label: "Abandon", variant: "secondary" },
  {
    id: "later",
    label: "Save and defer",
    variant: "secondary",
    until: { kind: "word", backlog: true },
  },
  { id: "build-it", label: "Build this plan", variant: "primary", default: true, builds: true },
];

/** A plan card an earlier version left up, with settings picked on its planner's approval. */
async function olderPlan() {
  const h = await plannerWithPlanCard({ parts: [GUARD] });
  const { cards } = h.supervisor;
  cards.put({ ...h.plan, actions: OLDER });
  const older = cards.get(h.plan.id);
  if (!older) throw new Error("the plan card is not up");
  h.cardDrafts.change(older.id, {
    since: 0,
    ...(older.lifecycleId ? { lifecycle: older.lifecycleId } : {}),
    buildSettings: { actionId: "build-it", settings: PICKS },
  });
  return { ...h, older, picked: () => h.cardDrafts.of(h.plan.id).buildSettings };
}
const ON_APPROVE = { actionId: "approve", settings: PICKS };

describe("settings picked on a plan's approval", () => {
  it("stay picked when the card is redrawn at launch, which is no news", async () => {
    const h = await olderPlan();
    await h.supervisor.disposeAll();
    const again = reboot(
      h,
      vi.fn(async () => fakeCrewmate()),
      {
        keptCardDraft: (id) => h.cardDrafts.kept(id),
        giveBackCardDraft: (id, lifecycle, draft) =>
          void h.cardDrafts.giveBack(id, lifecycle, draft),
      },
    );
    const redrawn = again.cards.get(h.plan.id);
    if (!redrawn) throw new Error("the plan card is not up");
    expect(redrawn.actions.map((action) => action.id)).toEqual([
      "save-and-defer",
      "abandon",
      "critique",
      "approve",
    ]);
    expect(h.picked()).toEqual(ON_APPROVE);
    expect(asksTheSame(h.older, redrawn)).toBe(true);
    expect(cardChanges(h.older, redrawn, 0)).toBeUndefined();
    await again.disposeAll();
  });

  it("stay picked when a saved plan comes back", async () => {
    const h = await olderPlan();
    h.supervisor.cardActions.act(h.plan.id, "later", "chrome");
    await tick();
    expect(h.supervisor.cards.get(h.plan.id)).toBeUndefined();
    h.supervisor.hostOps.runTaskOp(h.taskId, "start-task");
    await tick();
    expect(h.supervisor.cards.get(h.plan.id)?.actions.at(-1)?.id).toBe("approve");
    expect(h.picked()).toEqual(ON_APPROVE);
  });

  it("stay picked when its planner revises the card", async () => {
    const h = await olderPlan();
    await h.planCard({ parts: [GUARD], body: "<p>Part 1 adds the guard, in Settings.</p>" });
    expect(h.picked()).toEqual(ON_APPROVE);
  });
});

it("a question its planner revised into a plan is news, though it still asks the same", () => {
  const title = "The Gemini sign-in";
  const question = `<fieldset><legend>Where should the guard go?</legend>
<label><input type="radio" name="where" value="settings" data-inf-recommended> Settings</label>
<label><input type="radio" name="where" value="welcome"> Welcome</label></fieldset>`;
  const actions = OLDER.map(({ builds: _menu, ...action }) => action);
  const four = planCardActions({ parts: [GUARD], steps: [], designOnly: false }, undefined);
  const asked = { title, body: question, actions };
  const plan = { title, body: `<p>Part 1 adds the guard.</p>${question}`, actions: four };
  expect(asksTheSame(asked, plan as never)).toBe(false);
  expect(asksTheSame(asked, { ...plan, body: question } as never)).toBe(true);
});

it("the approval says it files what the answers pick when only a step waits on one", () => {
  const when = { question: "where", values: ["settings"] };
  const line = (steps: object[]) =>
    planCardActions({ parts: [GUARD], steps, designOnly: false }, undefined).at(-1)?.follows;
  expect(line([{}])).toBe(m.cardFollowsPlanApprove());
  expect(line([{}, { when }])).toBe(m.cardFollowsPlanApprovePicked());
});

describe("a button with no line of its own", () => {
  const actions = [
    { id: "leave", label: "Leave it as is" },
    { id: "build-it", label: "Build this plan", default: true },
  ];
  const steps = { required_actions: [GOOGLE_REQUEST] };

  it("passes on a plan of steps alone, whose buttons the app draws", async () => {
    const h = await plannerWithPlanCard({ parts: [GUARD] });
    h.tasks.placement.recordShape(h.taskId, { kind: "plan" }, null);
    await h.planCard({ ...steps, actions });
    expect(h.supervisor.cards.get(h.plan.id)?.actions.at(-1)?.label).toBe(
      m.cardPlanStartNextStep(),
    );
  });

  it.each([
    ["a design-only preview that lists parts", { parts: [GUARD], design_only: true }],
    ["steps on a task that plans nothing", steps],
  ])("is refused on %s", async (_name, fields) => {
    const h = await plannerWithPlanCard();
    await expect(h.planCard({ ...fields, actions })).rejects.toThrow(
      '"Leave it as is" (leave), "Build this plan" (build-it) have no follows',
    );
  });
});

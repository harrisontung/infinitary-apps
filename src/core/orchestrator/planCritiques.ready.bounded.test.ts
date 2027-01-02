/**
 * Formal verification, bounded check. The captain's words, on a plan card
 * with no Critique and no settings menu: "feels like we have too many variants
 * for how a plan card's buttons are rendered. they should be made
 * consistent!" (docs/delivery-rigor.md, "A plan card's buttons"):
 *
 *   A plan card carries exactly the four buttons the app draws, in order,
 *   whatever its crewmate wrote; any other card carries none the app adds.
 *
 * Every mix of a task (planning, answering, building), what its card declares
 * (no part, one that ships a change, one that answers, one that waits on an
 * answer; no step, one that waits for the approval, one that asks now; asking
 * or not; design-only or not) and the buttons its crewmate wrote - none, and
 * the sets real plan cards carried - goes through the real emit, and what the
 * card then shows is worked out below from the case alone. Beside it, the
 * same row at every state of a critique, as the app redraws it.
 */

import type { CardAction } from "@shared/cards";
import { describe, expect, it } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { GOOGLE_REQUEST, GUARD, PRIVACY } from "../../../tests/helpers/planCards";
import type { PlanCritiqueRun } from "../storage/taskRecordTypes";
import { isPlanCard } from "./planCards";
import { planCritiqueOf, recordCritiqueRun, refreshPlanCard } from "./planCritiques";

fakeCrewTimersEachTest();

const TASKS = {
  planning: { shape: { kind: "plan" }, readOnly: true },
  answering: { shape: { kind: "research" }, readOnly: true },
  building: { shape: { kind: "implement" }, readOnly: false },
} as const;

const PICKED = { question: "where", values: ["settings"] };
const CHECK = {
  id: "check",
  title: "Find who reads the page",
  goal: "Name who reads the privacy page.",
  kind: "research" as const,
  needs: [],
};
/** Each list of parts, whether one of them ships a change, and whether one waits on an answer. */
const PARTS = {
  none: { list: [], ships: false },
  change: { list: [PRIVACY, GUARD], ships: true },
  answer: { list: [CHECK], ships: false },
  "a change beside an answer": { list: [CHECK, GUARD], ships: true },
  "waiting on an answer": { list: [{ ...GUARD, when: PICKED }], ships: true },
} as const;
const STEPS = {
  none: {},
  "for the approval": { requiredActions: [GOOGLE_REQUEST] },
  "asked now": { requiredActions: [GOOGLE_REQUEST], stepsNow: [GOOGLE_REQUEST.id] },
} as const;

const SAYS = { follows: "Its author takes it from here." };
const APPROVE = { id: "approve", label: "Approve and build", default: true, ...SAYS };
const SAVE = {
  id: "defer",
  label: "Save and defer",
  until: { kind: "word", backlog: true },
  ...SAYS,
};
const LATER = { id: "later", label: "Save and defer", ...SAYS };
const ABANDON = { id: "abandon", label: "Abandon", declines: true, ...SAYS };
/** What crewmates wrote on real plan cards, each differing in the one thing it is named for. */
const WRITTEN = {
  "no buttons": [],
  "the full row": [SAVE, ABANDON, APPROVE],
  "a save that closes": [LATER, ABANDON, APPROVE],
  "the save last": [ABANDON, LATER, APPROVE],
  "an extra no": [LATER, ABANDON, { id: "no", label: "Decline", ...SAYS }, APPROVE],
  "an operation's words": [LATER, ABANDON, { ...APPROVE, label: "Start the next step" }],
  "a Critique again of its own": [
    ABANDON,
    { id: "critique", label: "Critique again", ...SAYS },
    { ...APPROVE, id: "build-it" },
  ],
  "a no in other words": [
    { id: "leave", label: "Leave it as is", ...SAYS },
    { ...APPROVE, id: "start-build" },
  ],
  "no Abandon": [LATER, { ...APPROVE, id: "go" }],
  "the approval first": [{ ...APPROVE, id: "approve-and-build" }, LATER, ABANDON],
  "until a word": [{ ...LATER, until: { kind: "word" } }, ABANDON, APPROVE],
  "the save as its default": [
    { ...SAVE, default: true },
    { id: "approve", label: "Approve and build", ...SAYS },
  ],
  "a lone approval": [APPROVE],
} as const;
/**
 * The only buttons refused on a card that is no plan: a decision keeps its
 * author's own, so it still owes two or three of them.
 */
const REFUSED: Partial<Record<string, string>> = {
  "an extra no": "a decision gives 2 or 3 actions, and this one gives 4",
  "a lone approval": "a decision gives 2 or 3 actions, and this one gives 1",
} satisfies Partial<Record<keyof typeof WRITTEN, string>>;

/** The four buttons, worked out from what the card declares and what its critique does. */
function row(parts: keyof typeof PARTS, run?: Pick<PlanCritiqueRun, "state">) {
  const { list, ships } = PARTS[parts];
  return [
    { id: "save-and-defer", label: "Save and defer", until: { kind: "word", backlog: true } },
    { id: "abandon", label: "Abandon", declines: true },
    {
      id: "critique",
      label: run?.state === "done" ? "Critique again" : "Critique",
      critique: true,
      ...(run?.state === "running" ? { off: "critique-running" } : {}),
    },
    {
      id: "approve",
      label: ships ? "Approve and build" : "Start the next step",
      default: true,
      ...(list.length > 0 ? { builds: true } : { menuOff: "no-crewmate" }),
    },
  ];
}

/** The facts of a button that say what it is and what the app added to it. */
const told = (actions: readonly CardAction[] = []) =>
  actions.map(({ id, label, until, declines, critique, off, builds, menuOff, ...rest }) => ({
    id,
    label,
    ...(until ? { until } : {}),
    ...(declines ? { declines } : {}),
    ...(critique ? { critique } : {}),
    ...(off ? { off } : {}),
    ...(rest.default ? { default: true } : {}),
    ...(builds ? { builds } : {}),
    ...(menuOff ? { menuOff } : {}),
  }));

const QUESTION = `<fieldset><legend>Where should the guard go?</legend>
<label><input type="radio" name="where" value="settings" data-inf-recommended> Settings</label>
<label><input type="radio" name="where" value="welcome"> Welcome</label>
<label><input type="radio" name="where" value="other" data-inf-write-in> Something else</label></fieldset>`;

async function home(task: keyof typeof TASKS) {
  const { shape, readOnly } = TASKS[task];
  const h = setup(fakeCrewmate());
  const { taskId } = await h.supervisor.intake.commission({
    title: "Plan the Gemini sign-in",
    intent: {
      ...intentOf("plan a Google sign-in for Gemini plans"),
      ...(readOnly ? { constraints: [{ kind: "read-only" as const }] } : {}),
    },
    shape,
  });
  await tick();
  let made = 0;
  /** One card of its own through the real emit: what it shows, or why it was refused. */
  const emit = async (fields: Record<string, unknown>) => {
    made += 1;
    const title = `Build the Gemini sign-in, plan ${made}`;
    try {
      await h.specs[0]?.onCard?.({
        id: `plan-${made}`,
        title,
        body: `<p>Plan ${made} adds the guard.</p>${QUESTION}`,
        ...fields,
      } as never);
    } catch (caught) {
      return { refused: String(caught) };
    }
    const card = h.supervisor.cards.snapshot().find((entry) => entry.title === title);
    if (!card) throw new Error("the card is not up");
    h.supervisor.cards.close(card.id, { kind: "crewmate", taskId });
    return { card };
  };
  return { ...h, taskId, emit };
}

describe("a plan card's buttons, for every card a crewmate can declare", () => {
  it.each(Object.keys(TASKS) as (keyof typeof TASKS)[])(
    "are the app's four on every plan card, and its author's on any other, on a task that is %s",
    async (task) => {
      const h = await home(task);
      let plans = 0;
      let checked = 0;
      for (const parts of Object.keys(PARTS) as (keyof typeof PARTS)[])
        for (const steps of Object.keys(STEPS) as (keyof typeof STEPS)[])
          for (const asking of [false, true])
            for (const designOnly of [false, true])
              for (const [wrote, actions] of Object.entries(WRITTEN)) {
                // Neither a change nor a design files parts, which their own refusals already say.
                const listed = PARTS[parts].list;
                if (listed.length > 0 && task === "building") continue;
                const at = JSON.stringify({ parts, steps, asking, designOnly, wrote });
                const { card, refused } = await h.emit({
                  actions,
                  ...(listed.length > 0 ? { planParts: listed } : {}),
                  ...STEPS[steps],
                  ...(asking ? { asking } : {}),
                  ...(designOnly ? { designOnly } : {}),
                });
                checked += 1;
                const plan =
                  task !== "building" &&
                  !designOnly &&
                  (listed.length > 0 || (task === "planning" && steps === "for the approval"));
                if (plan) {
                  plans += 1;
                  expect(refused, at).toBeUndefined();
                  expect(told(card?.actions), at).toEqual(row(parts));
                  continue;
                }
                const undeclared =
                  task === "planning" &&
                  actions.length > 0 &&
                  listed.length === 0 &&
                  steps === "none" &&
                  !asking &&
                  !designOnly;
                const why = undeclared ? "Declare parts" : REFUSED[wrote];
                if (why) {
                  expect(refused, at).toContain(why);
                  continue;
                }
                expect(refused, at).toBeUndefined();
                const shown = card?.actions ?? [];
                expect(
                  shown.filter((each) => each.critique || each.builds || each.menuOff || each.off),
                  at,
                ).toEqual([]);
                const authored: string[] = actions.map((each) => each.id);
                expect(
                  shown.map((each) => each.id).filter((id) => authored.includes(id)),
                  at,
                ).toHaveLength(authored.length);
              }
      const mixes = 3 * 2 * 2 * Object.keys(WRITTEN).length;
      expect(checked).toBe((task === "building" ? 1 : 5) * mixes);
      const withParts = 4 * 3 * 2 * Object.keys(WRITTEN).length;
      expect(plans).toBe(
        {
          planning: withParts + 2 * Object.keys(WRITTEN).length,
          answering: withParts,
          building: 0,
        }[task],
      );
    },
    120_000,
  );

  it("keep their place at every state of a critique, redrawn or put up again", async () => {
    const h = await home("planning");
    for (const parts of Object.keys(PARTS) as (keyof typeof PARTS)[])
      for (const state of [undefined, "running", "done", "not-run"] as const)
        for (const actions of [WRITTEN["no buttons"], WRITTEN["a no in other words"]]) {
          const declared = {
            id: "one-plan",
            title: `Plan with ${parts} parts`,
            body: `<p>The plan.</p>${QUESTION}`,
            actions,
            ...(PARTS[parts].list.length > 0 ? { planParts: PARTS[parts].list } : {}),
            requiredActions: [GOOGLE_REQUEST],
          };
          const shown = () =>
            told(
              h.supervisor.cards.snapshot().find((card) => card.title === declared.title)?.actions,
            );
          const at = JSON.stringify({ parts, state, wrote: actions.length });
          h.tasks.delivery.recordChangeEvidence(h.taskId, { planCritique: undefined });
          await h.specs[0]?.onCard?.(declared as never);
          expect(shown(), at).toEqual(row(parts));
          if (!state) continue;
          const plan = planCritiqueOf(h.tasks.get(h.taskId))?.shown;
          if (!plan) throw new Error(`${at}: no plan card to critique`);
          recordCritiqueRun(h.tasks, h.taskId, { ...plan, state, at: 1, findings: [] });
          refreshPlanCard(h.tasks, h.supervisor.cards, h.taskId);
          expect(shown(), at).toEqual(row(parts, { state }));
          await h.specs[0]?.onCard?.(declared as never);
          expect(shown(), `${at}, put up again`).toEqual(row(parts, { state }));
        }
  });

  it("are drawn on no closed plan", () => {
    const declared = { parts: [GUARD], steps: [], designOnly: false };
    const task = (status: string) =>
      ({ kind: "work", status, shape: { kind: "plan", deliverable: "answer" } }) as never;
    expect(isPlanCard(task("active"), declared)).toBe(true);
    expect(isPlanCard(task("done"), declared)).toBe(false);
  });
});

describe("a card that says too little, or too much, of what it is", () => {
  it("is refused on a planning task, naming what passes", async () => {
    const h = await home("planning");
    const { refused } = await h.emit({ actions: WRITTEN["the full row"] });
    for (const passes of [
      "Declare parts",
      "required_actions",
      "asking true",
      "continues true",
      "design_only true",
      "emit it with no actions",
    ])
      expect(refused).toContain(passes);
  });

  it("is refused where a plan card also asks for an effect or a consent", async () => {
    const h = await home("planning");
    const plan = { planParts: [GUARD] };
    const opens = { ...APPROVE, effect: { kind: "open", target: "settings" } };
    expect((await h.emit({ ...plan, actions: [ABANDON, opens] })).refused).toContain(
      "carries the effect open",
    );
    const allows = { action: "approve", covers: "One check on your account.", when: [PICKED] };
    expect((await h.emit({ ...plan, actions: [ABANDON, APPROVE], allows })).refused).toContain(
      "it also asks the captain's consent",
    );
  });

  it("makes a task nobody could read a planning task when it declares parts, and no other", async () => {
    const kindAfter = async (fields: Record<string, unknown>) => {
      const h = setup(fakeCrewmate());
      const { taskId } = await h.supervisor.intake.commission({
        title: "Gemini sign-in",
        intent: intentOf("look at the Gemini sign-in"),
      });
      await tick();
      expect(h.tasks.get(taskId)?.shape?.kind ?? "unclear").toBe("unclear");
      let refused: string | undefined;
      try {
        await h.specs[0]?.onCard?.({
          id: "gemini",
          title: "The Gemini sign-in",
          body: "<p>It needs a guard.</p>",
          actions: [ABANDON, APPROVE],
          ...fields,
        } as never);
      } catch (caught) {
        refused = String(caught);
      }
      const card = h.supervisor.cards.snapshot().find((entry) => entry.taskId === taskId);
      return {
        ...(refused ? { refused } : {}),
        kind: h.tasks.get(taskId)?.shape?.kind ?? "unclear",
        buttons: told(card?.actions),
      };
    };
    expect(await kindAfter({ planParts: [GUARD] })).toEqual({
      kind: "plan",
      buttons: row("change"),
    });
    expect((await kindAfter({ asking: true })).kind).toBe("unclear");
    // A card refused for anything else says nothing of what its task is.
    const opens = { ...APPROVE, effect: { kind: "open", target: "settings" } };
    const gone = { ...GUARD, into: "no-such-branch" };
    for (const refused of [
      { planParts: [GUARD], actions: [ABANDON, opens] },
      { planParts: [gone] },
    ])
      expect(await kindAfter(refused)).toEqual({
        refused: expect.stringContaining("Card refused"),
        kind: "unclear",
        buttons: [],
      });
  });
});

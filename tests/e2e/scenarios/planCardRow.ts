import type { ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario, ScenarioAnswer } from "../mockProvider";

/**
 * Two plans whose planner wrote buttons of its own. A first mate turn
 * carrying `PLAN_ROW_MARKER` spawns a read-only planning task; its mock
 * planner puts up the plan its title names: one of two parts that also asks
 * a question, or one of the person's own steps alone. On the approval of the
 * plan of two parts, the first mate files them with start_plan. The served
 * wake may reach the stand-in JSON-escaped, so its quotes may carry a
 * backslash.
 */
export const PLAN_ROW_MARKER = "plan the row:";
export const PARTS_PLAN = "tide board";
export const STEPS_PLAN = "harbor sign-in";
export const PARTS_CARD = "Plan: post the tide board each morning";
export const STEPS_CARD = "Plan: ask the harbor for a sign-in";
export const PARTS_BUILD = "Post the tide board each morning";
/** The planner's own buttons, which miss the save and put the app's approval in other words. */
export const PLANNER_BUTTONS = [
  { id: "leave", label: "Leave it as is", follows: "Nothing is filed." },
  {
    id: "build-it",
    label: "Build this plan",
    default: true,
    follows: "Its parts are filed.",
  },
];
export const PARTS_LATER_LABEL = "At nine";

type PlanArgs = Extract<ScriptedCall, { name: "emit_card" }>["args"];

const CARDS: Record<typeof PARTS_PLAN | typeof STEPS_PLAN, PlanArgs> = {
  [PARTS_PLAN]: {
    id: "plan-tide-board",
    title: PARTS_CARD,
    body: `<p>The board posts the next day's tides, so a skipper reads them before sailing.</p><fieldset><legend>When does it post?</legend><label><input type="radio" name="hour" value="six" data-inf-recommended> At six</label><label><input type="radio" name="hour" value="nine"> ${PARTS_LATER_LABEL}</label><label><input type="radio" name="hour" value="other" data-inf-write-in> Something else</label></fieldset>`,
    asking: true,
    parts: [
      {
        id: "tide-board",
        title: PARTS_BUILD,
        goal: "The harbor board shows the next day's tides every morning.",
        kind: "implement",
        needs: [],
      },
      {
        id: "tide-page",
        title: "Say on the help page when the board posts",
        goal: "The help page names the hour the board posts.",
        kind: "implement",
        needs: [{ on: "tide-board" }],
      },
    ],
  },
  [STEPS_PLAN]: {
    id: "plan-harbor-sign-in",
    title: STEPS_CARD,
    body: "<p>The harbor's readings need a sign-in only you can ask for.</p>",
    required_actions: [
      {
        id: "harbor-request",
        target: "The harbor office",
        title: "Ask the harbor for a sign-in",
        consequence: "Until the harbor answers, the board has no readings.",
        whyOnlyYou: "The harbor gives a sign-in only to the account's owner.",
        instructions: ["Open the harbor's site.", "Send the request."],
        criterion: "The harbor shows the request as sent.",
        prerequisites: [],
        completion: { kind: "manual", label: "I sent it" },
      },
    ],
  },
};

const APPROVED = /\\?"event\\?":\\?"answer_task_closed\\?",\\?"task\\?":\{\\?"id\\?":\\?"([\w-]+)/;

export const planCardRow: Scenario =
  () =>
  ({ isFirstmate, wantsStream, latestUserTail, hasToolResults }): ScenarioAnswer | undefined => {
    if (!wantsStream) return undefined;
    const approved =
      isFirstmate &&
      latestUserTail.includes(`Plan the ${PARTS_PLAN}`) &&
      APPROVED.exec(latestUserTail)?.[1];
    if (approved)
      return hasToolResults
        ? { text: "Filed the tide board's parts." }
        : { calls: [{ name: "update_task", args: { task: approved, start_plan: {} } }] };
    if (!latestUserTail.includes(PLAN_ROW_MARKER)) return undefined;
    const plan = ([PARTS_PLAN, STEPS_PLAN] as const).find((name) =>
      latestUserTail.includes(`${PLAN_ROW_MARKER} ${name}`),
    );
    if (!plan) return undefined;
    if (hasToolResults) return isFirstmate ? undefined : { text: "done" };
    if (isFirstmate)
      return {
        calls: [
          {
            name: "spawn_crewmate",
            args: {
              title: `Plan the ${plan}`,
              goal: `Plan the ${plan} and put the plan up for approval.`,
              user_words: `${PLAN_ROW_MARKER} ${plan}`,
              constraints: [{ kind: "read-only" }],
              shape: { kind: "plan" },
            },
          },
        ],
      };
    return {
      calls: [
        { name: "emit_card", args: { ...CARDS[plan], actions: PLANNER_BUTTONS } },
        { name: "report", args: { text: "The plan card is up." } },
      ],
    };
  };

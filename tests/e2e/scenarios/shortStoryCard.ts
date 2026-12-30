import { RISK_DIMENSIONS } from "@shared/risk";
import type { ScriptedCall } from "../../helpers/scriptedCalls";
import { REVIEWED_TIER_PROMPT_MARKER, type Scenario } from "../mockProvider";
import { servedInstructions } from "../providerRequest";
import { mockStory } from "./changeStory";
import { mergeShellCall, mergeShellTurn } from "./mergeShell";

/**
 * INF-18951: a crewmate ends its change with the one command its
 * instructions write out. The scripted crewmate copies that command from the
 * prompt the app served it, puts its own words in the six fields and runs it
 * in its shell; a second crewmate shows the same change from the full story.
 * It is a hermetic replay of the host's part, not a claim that a live model
 * copies the command.
 */
export const SHORT_STORY_MARKER = "end the meter change with a short story";
export const FULL_STORY_MARKER = "end the meter change with the full story";
export const CAREFUL_SHORT_STORY_MARKER = `end the meter work short, ${REVIEWED_TIER_PROMPT_MARKER}`;
export const SHORT_STORY_TITLE = "fix(meter): show the true reading";
export const FULL_STORY_TITLE = "fix(meter): read the true value";
export const SHORT_STORY_OPEN = "The gauge beside the meter still reads high.";

/** A change that leaves two findings open: one nobody has, and one a task filed earlier holds. */
export const FOUND_STORY_MARKER = "end the meter change with two findings open";
export const FOUND_STORY_TITLE = "fix(meter): show the used units";
export const FOUND_NEW_OPEN = "The needle sticks at zero after a restart.";
export const FOUND_HELD_OPEN = "The meter's log rotates a day late.";
export const FOUND_NEW_TASK = "Free the stuck needle";
export const FOUND_HELD_TASK = "Rotate the meter's log on time";

const WHY = "The meter read high, so its bill was wrong.";
const CHANGED = "The meter's reading matches what was used.";
const CHECKED = { check: "Meter test", result: "3 passed, and one failed before the fix." };
const BEHAVIOR = "Every reading changes.";
const LOW = Object.fromEntries(RISK_DIMENSIONS.map((dimension) => [dimension, "low"]));
const SHORT = {
  title: SHORT_STORY_TITLE,
  why: WHY,
  changed: [CHANGED],
  checked: [CHECKED],
  risk: { ...LOW, behavior: `medium: ${BEHAVIOR}` } as Record<string, string>,
  open: [SHORT_STORY_OPEN],
};

const SERVED = /(infinitary-change-axi merge-card [^\n]*<<'STORY'\n)([\s\S]*?)(\nSTORY\n\)")/;

/** The served command as the prompt writes it, holding this story. */
function served(body: string, story: object): string {
  const [, open, example, close] = servedInstructions(body).match(SERVED) ?? [];
  if (!open || !example || !close) throw new Error("The prompt writes out no short story command.");
  const fields = Object.keys(JSON.parse(example) as object);
  if (fields.join() !== Object.keys(SHORT).join())
    throw new Error(`The served story names other fields: ${fields.join(", ")}`);
  return `${open}${JSON.stringify(story)}${close}`;
}

const change = (body: string, title: string) =>
  mergeShellCall(
    body,
    [
      "printf 'export const meter = 1;\\n' > meter.ts",
      "git add meter.ts",
      `git commit -q -m '${title}'`,
      "git rev-parse main HEAD",
    ].join(" && "),
  );
const mergeCard = (flag: string, story: object) =>
  `infinitary-change-axi merge-card --id merge-change ${flag} "$(cat <<'STORY'\n${JSON.stringify(story)}\nSTORY\n)"`;

/**
 * The first mate woken by the report whose story leaves the two findings
 * open: it files the one nobody has and names the task that holds the other,
 * each time with the change the ask names. An ask naming none is answered
 * with none.
 */
function answerFindings(body: string, asked: string): ScriptedCall[] {
  const change = asked.match(/found_on ([\w-]+)/)?.[1];
  const holder = body.match(/Planned ([\w-]+) \\+"Rotate the meter/)?.[1];
  if (!holder) throw new Error("The first mate never filed the task that holds a finding.");
  return [
    {
      name: "create_task",
      args: {
        title: FOUND_NEW_TASK,
        goal: "The needle moves after a restart.",
        ...(change ? { found_on: change } : {}),
      },
    },
    ...(change ? [{ name: "update_task" as const, args: { task: holder, found_on: change } }] : []),
  ];
}

export const shortStoryCard: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (isFirstmate && wantsStream && latestUserTail.includes(FOUND_NEW_OPEN))
      return hasToolResults
        ? { text: "Both findings have a task." }
        : { calls: answerFindings(body, latestUserTail) };
    if (isFirstmate || !wantsStream) return undefined;
    const marker = [
      SHORT_STORY_MARKER,
      FULL_STORY_MARKER,
      FOUND_STORY_MARKER,
      CAREFUL_SHORT_STORY_MARKER,
    ].find((words) => body.includes(words));
    if (!marker) return undefined;
    const { results, pending } = mergeShellTurn(body, marker);
    if (pending) return { text: "" };
    const { deps: _left, ...unrated } = SHORT.risk;
    const steps: Record<string, (() => ScriptedCall)[]> = {
      [SHORT_STORY_MARKER]: [
        () => change(body, SHORT_STORY_TITLE),
        () => mergeShellCall(body, served(body, { ...SHORT, risk: unrated })),
        () => mergeShellCall(body, served(body, SHORT)),
        () => mergeShellCall(body, served(body, SHORT)),
      ],
      [FULL_STORY_MARKER]: [
        () => change(body, FULL_STORY_TITLE),
        () =>
          mergeShellCall(
            body,
            mergeCard("--story", {
              ...mockStory(FULL_STORY_TITLE, results[0]),
              why: [WHY],
              whatChanged: [CHANGED],
              before: ["The meter read 12 units for 10 used."],
              after: ["The meter reads 10 units for 10 used."],
              checked: [CHECKED],
              risk: Object.fromEntries(
                RISK_DIMENSIONS.map((dimension) => [
                  dimension,
                  dimension === "behavior"
                    ? { level: "medium", why: BEHAVIOR }
                    : { level: "low", why: "Only the meter's own file." },
                ]),
              ),
              unfinished: [SHORT_STORY_OPEN],
            }),
          ),
      ],
      [FOUND_STORY_MARKER]: [
        () => change(body, FOUND_STORY_TITLE),
        () =>
          mergeShellCall(
            body,
            served(body, {
              ...SHORT,
              title: FOUND_STORY_TITLE,
              open: [FOUND_NEW_OPEN, FOUND_HELD_OPEN],
            }),
          ),
      ],
      [CAREFUL_SHORT_STORY_MARKER]: [
        () => change(body, SHORT_STORY_TITLE),
        () => mergeShellCall(body, mergeCard("--short-story", SHORT)),
      ],
    };
    const next = steps[marker]?.[results.length];
    return next ? { calls: [next()] } : { text: "Waiting for the captain." };
  };

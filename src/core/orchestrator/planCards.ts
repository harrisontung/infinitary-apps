import { hasBuildMenu } from "@shared/buildMenu";
import { buttonLabel } from "@shared/cardLeave";
import { type Card, requestWriteEffectOf } from "@shared/cards";
import { englishOf, type SaidPart, saidPart } from "@shared/i18n/said";
import { PLAN_CRITIQUE_ACTION } from "@shared/planCritique";
import { declaresPlan, isAnswerPart, type PlanPart } from "@shared/planParts";
import type { KeptCardDraft } from "@shared/putOff";
import type { RequiredAction, RequiredActionOffer } from "@shared/requiredActions";
import { KIND_SOURCE } from "../routing/kindClassifier";
import {
  CardRefusedError,
  type DeclaredAction,
  type DeclaredCardInput,
  type EmittedAction,
} from "../session/tools";
import type { TaskRecord } from "../storage/taskRecords";
import type { PlanCritiqueRun } from "../storage/taskRecordTypes";
import { TaskService } from "../tasks/taskService";
import type { CardServiceHost } from "./cardStackTypes";
import { deliverableOf } from "./workShape";

/**
 * The one owner of plan cards (docs/delivery-rigor.md, "A plan card's
 * buttons"): which cards are plans, and the buttons the app draws on each.
 * Both are read from what the card declares, never from its buttons or words,
 * so no crewmate's wording can cost a plan its Critique or its settings menu.
 */

/** What makes a card a plan, and what its buttons say. */
export type PlanDeclared = {
  parts: readonly Pick<PlanPart, "kind" | "when">[];
  /** The captain's steps its approval files; a step the card files now is none of them. */
  steps: readonly Pick<RequiredAction, "when">[];
  designOnly: boolean;
};

/** What a crewmate's card declares, before the host words anything. */
export function planDeclaredBy(card: {
  planParts?: readonly PlanPart[];
  requiredActions?: readonly Pick<RequiredAction, "id" | "when">[];
  stepsNow?: readonly string[];
  designOnly?: boolean;
}): PlanDeclared {
  const now = new Set(card.stepsNow ?? []);
  return {
    parts: card.planParts ?? [],
    steps: (card.requiredActions ?? []).filter((step) => !now.has(step.id)),
    designOnly: card.designOnly === true,
  };
}

/** What a card already up declared, from the offer its task kept; nothing when the offer is another card's. */
export function planDeclaredOn(
  offer: RequiredActionOffer | undefined,
  card: { id: string; designOnly?: boolean },
): PlanDeclared {
  const own = offer?.cardId === card.id ? offer : undefined;
  return {
    parts: own?.chain?.parts ?? [],
    steps: own?.actions ?? [],
    designOnly: card.designOnly === true,
  };
}

/**
 * Whether a card is a plan: an open answer task's card that declares parts,
 * or on a planning task steps for the captain alone. A design-only preview
 * files nothing, so it is none.
 */
export function isPlanCard(task: TaskRecord | undefined, declared: PlanDeclared): boolean {
  if (task?.kind !== "work" || TaskService.isClosed(task)) return false;
  if (deliverableOf(task) !== "answer" || !declaresPlan(declared)) return false;
  return declared.parts.length > 0 || task.shape?.kind === "plan";
}

const follows = (line: SaidPart) => ({ follows: englishOf(line), followsSaid: line });

/** Critique, which never leaves a plan card: off while one runs, and again once one finished. */
export function planCritiqueAction(run: PlanCritiqueRun | undefined): EmittedAction {
  return {
    id: PLAN_CRITIQUE_ACTION,
    ...buttonLabel(saidPart(run?.state === "done" ? "cardPlanCritiqueAgain" : "cardPlanCritique")),
    critique: true,
    ...(run?.state === "running" ? { off: "critique-running" as const } : {}),
  };
}

/**
 * A plan card's buttons, the same four in the same order on every one: Save
 * and defer, Abandon, Critique, then the approval, its default. The app says
 * what the save and Critique do from their own facts (`appFollowsOf`).
 */
export function planCardActions(
  { parts, steps }: PlanDeclared,
  run: PlanCritiqueRun | undefined,
): EmittedAction[] {
  const ships = parts.some((part) => !isAnswerPart(part));
  const picked = [...parts, ...steps].some((each) => each.when);
  return [
    {
      id: "save-and-defer",
      ...buttonLabel(saidPart("cardPlanSaveAndDefer")),
      until: { kind: "word", backlog: true },
    },
    {
      id: "abandon",
      ...buttonLabel(saidPart("cardPlanAbandon")),
      ...follows(saidPart("cardFollowsPlanAbandon")),
      declines: true,
    },
    planCritiqueAction(run),
    {
      id: "approve",
      ...buttonLabel(saidPart(ships ? "cardPlanApproveAndBuild" : "cardPlanStartNextStep")),
      ...follows(saidPart(picked ? "cardFollowsPlanApprovePicked" : "cardFollowsPlanApprove")),
      default: true,
      // Steps alone start no crewmate, so the settings menu has nothing to set.
      ...(parts.length > 0 ? { builds: true as const } : { menuOff: "no-crewmate" as const }),
    },
  ];
}

/**
 * Settings the captain picked on a plan's approval, kept for the approval the
 * card carries now: the app's own takes another id than its author's had.
 */
export function onApproval(draft: KeptCardDraft, card: Pick<Card, "actions">): KeptCardDraft {
  const approval = card.actions.find(hasBuildMenu);
  if (!approval || !draft.buildSettings) return draft;
  return { ...draft, buildSettings: { ...draft.buildSettings, actionId: approval.id } };
}

/** An open card's approval changed its id, so the settings picked on it follow (`onApproval`). */
export function followApproval(
  host: Pick<CardServiceHost, "keptDraft" | "giveBackDraft">,
  before: Pick<Card, "actions">,
  card: Card,
): void {
  const approval = card.actions.find(hasBuildMenu);
  if (!approval || before.actions.find(hasBuildMenu)?.id === approval.id) return;
  const buildSettings = host.keptDraft?.(card.id)?.buildSettings;
  if (!buildSettings) return;
  host.giveBackDraft?.(card.id, card.lifecycleId, onApproval({ answers: [], buildSettings }, card));
}

const consents = (input: DeclaredCardInput): boolean =>
  Boolean(input.allows || input.validationDecision || input.standing || input.browserHandoff);

/** Refuse a plan card that also asks for something its approval does not give. */
export function refusePlanAsks(input: DeclaredCardInput): void {
  const effect = (input.actions ?? []).find((action) => action.effect);
  if (!effect && !consents(input)) return;
  // i18n-exempt: a refusal served only to the crewmate that emitted the card
  const asks = effect
    ? `its action "${effect.id}" also ${requestWriteEffectOf(effect) ? "sends a kept write" : `carries the effect ${effect.effect?.kind}`}`
    : "it also asks the captain's consent";
  // i18n-exempt: a refusal served only to the crewmate that emitted the card
  const why = `a card that declares parts or steps is a plan card, whose buttons the app draws, and ${asks}. Put that on a card of its own, with its own id, and emit the plan with no actions.`;
  throw new CardRefusedError(`Card refused: ${why}`, "shape", why);
}

/**
 * Refuse a planning task's decision that says nothing of what it is: the app
 * would draw it neither as a plan nor as a question, and approving it files
 * nothing.
 */
export function refuseUndeclaredPlan(task: TaskRecord | undefined, input: DeclaredCardInput): void {
  const actions: readonly DeclaredAction[] = input.actions ?? [];
  if (task?.shape?.kind !== "plan" || actions.length === 0) return;
  if (input.planParts?.length || input.requiredActions?.length) return;
  if (input.asking || input.continues || input.designOnly || consents(input)) return;
  if (actions.some((action) => action.effect)) return;
  // i18n-exempt: a refusal served only to the crewmate that emitted the card
  const why =
    "a planning task's card with buttons says what it is. Declare parts, one for each piece its approval files, or required_actions for the captain's own steps: the app then draws the plan's buttons. Declare asking true for a question the plan waits on, continues true when you go on whatever they choose, or design_only true for a preview that builds nothing. With nothing to choose, emit it with no actions.";
  throw new CardRefusedError(`Card refused: ${why}`, "shape", why);
}

/**
 * Whether a task that declares parts is a plan nobody could read as one: its
 * kind was never settled, nothing it was filed with says it ships a change,
 * and it has pushed none.
 */
export function becomesPlan(task: TaskRecord | undefined): task is TaskRecord {
  if (task?.kind !== "work" || TaskService.isClosed(task)) return false;
  const shape = task.shape;
  if (shape && shape.kind !== "unclear") return false;
  if (deliverableOf(task) !== "change" || shape?.in_place || shape?.internal_step) return false;
  if (shape?.kind_source?.startsWith("host:")) return false;
  const { delivery } = task;
  return !delivery?.headSha && !delivery?.changeLabel && delivery?.prNumber === undefined;
}

/** The kind such a task takes; its source keeps the classifier from sorting it again. */
export const PLAN_SHAPE = {
  kind: "plan",
  kind_source: `${KIND_SOURCE.planned}plan-card`,
  deliverable: "answer",
} as const;

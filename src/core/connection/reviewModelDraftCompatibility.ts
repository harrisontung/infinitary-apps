import { type CardDraft, ENDED_CARD_DRAFTS } from "@shared/cardDrafts";
import { REVIEW_MODEL_MENU } from "@shared/reviewModels";
import { contractChange, listsChange } from "./contractChanges";

/**
 * What a card's draft gained after drafts themselves: the review button's
 * model pick (`review-model-menu.md`) and an ended card's count of picks not
 * sent (`ended-card-drafts.md`). A view from before either reads a draft
 * strictly, so one field it does not know would leave every draft unreadable
 * there: it is sent without it.
 */
export const REVIEW_MODEL_MENU_CHANGE = contractChange(REVIEW_MODEL_MENU);
const ENDED_CARD_DRAFTS_CHANGE = contractChange(ENDED_CARD_DRAFTS);

/** One draft as a client reads it: without each field whose change its hello does not list. */
export function draftFor(
  draft: CardDraft,
  changes: readonly string[] | null | undefined,
): CardDraft {
  const { reviewModel, unsentPicks, ...kept } = draft;
  return {
    ...kept,
    ...(reviewModel !== undefined && listsChange(changes, REVIEW_MODEL_MENU_CHANGE)
      ? { reviewModel }
      : {}),
    ...(unsentPicks !== undefined && listsChange(changes, ENDED_CARD_DRAFTS_CHANGE)
      ? { unsentPicks }
      : {}),
  };
}

/** A drafts read's or a draft change's answer, as `draftFor` sends each draft in it. */
export function draftsFor(
  channel: string,
  value: unknown,
  changes: readonly string[] | null | undefined,
): unknown {
  if (channel === "inf:cards:drafts" && Array.isArray(value))
    return value.map((draft: CardDraft) => draftFor(draft, changes));
  if (
    channel === "inf:cards:draft" &&
    value &&
    typeof value === "object" &&
    "draft" in value &&
    value.draft
  ) {
    const { draft, ...rest } = value as { draft: CardDraft };
    const { reviewModel, ...passedKept } =
      (rest as { passed?: Record<string, unknown> }).passed ?? {};
    const pick =
      reviewModel !== undefined && listsChange(changes, REVIEW_MODEL_MENU_CHANGE)
        ? { reviewModel }
        : {};
    return {
      ...rest,
      draft: draftFor(draft, changes),
      ...("passed" in rest ? { passed: { ...passedKept, ...pick } } : {}),
    };
  }
  return value;
}

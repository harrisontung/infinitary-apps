import { settleEffectOf } from "@shared/cardActionEffects";
import type { Card } from "@shared/cards";
import type { EmittedAction } from "../session/tools";

/**
 * A card's buttons as its row keeps them, from what was declared or the host
 * worded. The footer reads the same on every card (design skill
 * ResponseCard): the other choices, then the default last, which is the
 * primary button (WI-10), never an accident of which option came last.
 */
export function footerActions(actions: readonly EmittedAction[]): Card["actions"] {
  const rank = (action: EmittedAction) => (action.default ? 1 : 0);
  return [...actions]
    .sort((a, b) => rank(a) - rank(b))
    .map((action) => {
      // A destructive choice reads as one: declared danger, or a discard
      // (which is always destructive). Danger outranks the default's primary.
      const danger = action.danger === true || settleEffectOf(action) !== undefined;
      return {
        id: action.id,
        label: action.label,
        ...(action.labelSaid ? { labelSaid: action.labelSaid } : {}),
        ...(action.follows ? { follows: action.follows } : {}),
        ...(action.followsSaid ? { followsSaid: action.followsSaid } : {}),
        variant: danger
          ? ("danger" as const)
          : action.default
            ? ("primary" as const)
            : ("secondary" as const),
        ...(action.default ? { default: true } : {}),
        ...(action.effect ? { effect: action.effect } : {}),
        ...(danger ? { danger: true } : {}),
        ...(action.declines ? { declines: true as const } : {}),
        ...(action.care ? { care: action.care } : {}),
        ...(action.critique ? { critique: true as const } : {}),
        ...(action.advise ? { advise: true as const } : {}),
        ...(action.builds ? { builds: true as const } : {}),
        ...(action.off ? { off: action.off } : {}),
        ...(action.menuOff ? { menuOff: action.menuOff } : {}),
        ...(action.until ? { until: action.until } : {}),
      };
    });
}

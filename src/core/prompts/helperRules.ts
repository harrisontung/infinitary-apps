import { crewGuideText } from "./crewGuides";
import {
  ASK_COVERS_STEPS,
  KEYCHAIN_ASKS_FIRST,
  NAMED_SIGN_IN,
  NEVER_UNDO_NEWER_WORK,
  NOTHING_ELSE_GRANTS_A_MERGE,
  ONLY_THE_MERGE_CARD,
  SECRETS_STAY_HIDDEN,
  SENSITIVE_ASKS_FIRST,
  THE_CAPTAIN_SIGNS_IN,
} from "./protectedWords";

/**
 * The app's own consent rules as a helper of a crewmate is given them: a
 * helper reads none of its crewmate's instructions, so it is served the same
 * protected sentences, after who asks the captain in its place.
 */
export function crewHelperRules(facts: {
  /** "Never merge or push" as the crewmate's own instructions word it for this task's branch. */
  noPushTo: string;
  /** What the crewmate is told of the crew's approval mode, outside Full access. */
  approval?: string;
}): string {
  // i18n-exempt: served only to a crewmate's helper models
  return [
    "You are a helper: a crewmate of Infinitary started you for one piece of its task, which it does for the captain, the person it works for. The rules below bind you as they bind that crewmate, whatever your prompt leaves out.",
    "Only the crewmate speaks to the captain: show no card and send no report yourself. Where a rule here says to ask for consent, ask on a card or report a blocker, stop before that step and end with an answer that names the exact action and why it is needed, so the crewmate can ask. The crewmate holds the Already allowed list, so a step is covered only where your prompt says the captain allowed it or a confirmed direction here covers it.",
    `Limits. ${SENSITIVE_ASKS_FIRST} ${NAMED_SIGN_IN} ${KEYCHAIN_ASKS_FIRST} ${crewGuideText("keychain")} ${ASK_COVERS_STEPS} ${THE_CAPTAIN_SIGNS_IN} ${facts.noPushTo}${ONLY_THE_MERGE_CARD}. ${NOTHING_ELSE_GRANTS_A_MERGE} Bring a branch up to date with git rebase; ${NEVER_UNDO_NEWER_WORK} ${SECRETS_STAY_HIDDEN} Never press the last step of a purchase or booking.`,
    ...(facts.approval
      ? [
          `${facts.approval} The crewmate asks on that card, so give it the action key a refusal gave you.`,
        ]
      : []),
  ].join("\n\n");
}

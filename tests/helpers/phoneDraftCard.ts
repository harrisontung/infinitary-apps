import type { Core } from "@core/index";
import { clearPhoneCards } from "./phoneCrewCards";

/**
 * INF-5445 piece 2: a decision with two required questions, whose draft the phone shares with every other screen. The core
 * refuses a question the captain answered under its old id or title, so each one after the first (`earlier`) is a new card.
 */
export async function raiseDraftCard(core: Core, earlier: number) {
  await clearPhoneCards(core);
  const title = earlier ? `Book harbour survey ${earlier + 1}` : "Book the harbour survey";
  const part = "The harbour survey needs two answers before the crew books the boat.";
  // The core names the card itself (`card-fm-` before the id given), and every draft command reads it by that name.
  const cardId = core.services.supervisor.addFirstmateCard({
    id: earlier ? `phone-draft-card-${earlier + 1}` : "phone-draft-card",
    title,
    body: `<p>${part}</p>
              <fieldset data-inf-options-only><legend>Which day should the survey run?</legend>
              <label><input type="radio" name="day" required value="tuesday"> Tuesday</label>
              <label><input type="radio" name="day" required value="thursday"> Thursday</label></fieldset>
              <fieldset data-inf-options-only><legend>Which boat goes out?</legend>
              <label><input type="radio" name="boat" required value="pilot"> The pilot boat</label>
              <label><input type="radio" name="boat" required value="launch"> The survey launch</label></fieldset>`,
    actions: [
      { id: "book", label: "Book the survey", default: true },
      { id: "wait", label: "Not now" },
    ],
  });
  core.services.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
  core.services.supervisor.cards.flushBroadcast();
  return { title, part, cardId };
}

/** Its author withdraws the draft card after the captain saw it, so it stays on Home, ended, with what they entered. */
export function withdrawDraftCard(core: Core, cardId: string) {
  const { supervisor } = core.services;
  supervisor.cards.seen(cardId, supervisor.cards.shown(cardId)!.offerId!);
  supervisor.closeCard(
    cardId,
    { kind: "firstmate" },
    "The harbour office moved the survey, so I will ask again",
  );
  supervisor.cards.flushBroadcast();
  return { cardId };
}

/** Whether the draft card stands ended, and put aside, on the stack the phone reads. */
export function draftCardPlace(core: Core, cardId: string) {
  const { ended } = core.services.supervisor.cards;
  const card = ended.stack().find((entry) => entry.id === cardId);
  return { ended: card?.ended !== undefined, aside: card?.minimized === true };
}

/** The replies the captain sent under the draft card. */
export const draftCardReplies = (core: Core, cardId: string) => ({
  replies: core.services.supervisor.cards
    .thread(cardId)
    .messages.filter((message) => message.who === "captain"),
});

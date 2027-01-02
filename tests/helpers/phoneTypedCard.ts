import type { Core } from "@core/index";
import { clearPhoneCards } from "./phoneCrewCards";

const TITLE = "When should the harbour walk start?";
const FIRST = "The walk starts at six.";
const REVISED = "The walk now starts at eight, after the tide turns.";
const FIELD = "A note for the crew";
const KEEP = "Keep this start";

let opened = 0;

/** The phone cards-revise part's decision with a text box in its body, which the first mate revises under the typing. */
function put(core: Core, first: string) {
  core.services.supervisor.addFirstmateCard({
    id: `phone-typed-card-${opened}`,
    title: TITLE,
    body: `<p>${first}</p><p><label for="crew">${FIELD}</label><br><textarea id="crew" name="crew_note" rows="2"></textarea></p>`,
    actions: [
      { id: "later", label: "Not now" },
      { id: "keep", label: KEEP, default: true },
    ],
  });
  core.services.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
  core.services.supervisor.cards.flushBroadcast();
}

/** The test home's two commands for it: `typed-card` puts it up, `typed-card-revise` revises it. */
export async function typedCardCommand(core: Core, command: string | undefined) {
  if (command === "typed-card-revise") {
    put(core, REVISED);
    return { revised: REVISED };
  }
  await clearPhoneCards(core);
  // A card of its own each time: the first mate has not read the answer given on the one before, so its id is refused.
  opened += 1;
  put(core, FIRST);
  return { title: TITLE, first: FIRST, field: FIELD, choice: KEEP };
}

import type { Core } from "@core/index";

/** Empties the first mate's stage of every card, as a person would. */
export async function emptyCards(core: Core): Promise<void> {
  // A note leaves through its own Got it; the corner only puts a card aside (INF-2794).
  for (const card of await core.dispatch("inf:cards:list", []))
    await core.dispatch(
      card.noteDone && !card.noteDone.closesTask ? "inf:cards:note-done" : "inf:cards:close",
      [card.id],
    );
}

/** Empties the stage for the crew animation's own fixture, and says so when a card stays. */
export async function clearForCharacter(core: Core): Promise<void> {
  // The previous journey's crew note is obsolete for this fixture. Its author withdraws it:
  // reading this ordinary note would wake that crew and produce another Rivet count card.
  for (const card of await core.dispatch("inf:cards:list", [])) {
    const crew = card.author === "crewmate" ? card.taskId : undefined;
    if (card.author === "firstmate" || crew)
      core.services.supervisor.closeCard(
        card.id,
        crew ? { kind: "crewmate", taskId: crew } : { kind: "firstmate" },
        "Character fixture",
      );
  }
  // A card the phone saw stays ended on the stage (INF-3071); closing it tells nobody.
  for (const card of await core.dispatch("inf:cards:list", []))
    if (card.ended) await core.dispatch("inf:cards:close", [card.id]);
  const remaining = (await core.dispatch("inf:cards:list", [])).map((card) => card.author);
  if (remaining.length) throw new Error(`The stage keeps cards by ${remaining.join(", ")}`);
}

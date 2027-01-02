/**
 * What `record_knowledge` takes and keeps out. A crewmate reads all of it in the
 * tool's description. The first mate records far less often than it calls its other
 * tools, so its description keeps what decides whether to record at all, and its
 * knowledge guide (`firstmateGuides.ts`) holds the rest, read before it records
 * (docs/orchestrator-contract.md, "How a trim works"). One copy serves both.
 */

const ONLY =
  "Record only user-owned knowledge: personal context or a source the captain asked to save.";
const PLACES = "Project facts stay in the project; investigations on the task.";
const DIRECTIONS = "Standing directions use the first mate's app_change direction.";
const NEVER =
  "A direction is an imperative directive, not an observation. Revise an existing direction, never duplicate it. Skip trivia, raw dumps, task progress and TODOs. Intentions belong in schedule_prompt or a queued task.";
const WRITES = [
  "Personal context comes only from the captain's words, never an import. Crewmates write facts and requested sources, never directions or retirements.",
  "publish a concept (title, aliases, text) or finding (text, basis, about, conditions, sources); an article keeps a short excerpt and reuses its url's concept.",
  "revise your finding or any writable concept (expected_revision); assess or relate to disagree. Grants no permission.",
].join(" ");

export const RECORD_KNOWLEDGE_DESCRIPTION = [ONLY, PLACES, DIRECTIONS, NEVER, WRITES].join(" ");

// i18n-exempt: a tool description served to the first mate
export const FIRSTMATE_RECORD_KNOWLEDGE_DESCRIPTION = `${ONLY} Read the knowledge guide first. ${NEVER}`;

/** The first mate's knowledge guide: what its `record_knowledge` description leaves here. */
export const KNOWLEDGE_GUIDE = `record_knowledge: ${[PLACES, DIRECTIONS, WRITES].join(" ")}`;

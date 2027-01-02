import type { Scenario } from "../mockProvider";

/** The first mate closes the task with the id that follows, as finished. */
export const SAVED_CLOSE_MARKER = "close this task as finished: ";
/** The first mate starts a review of the task with the id that follows. */
export const SAVED_REVIEW_MARKER = "start the review of this task: ";
/** The first mate merges the task with the id that follows on this computer. */
export const SAVED_MERGE_MARKER = "merge this task: ";
/** The first mate starts another attempt at the task with the id that follows. */
export const SAVED_REPLACE_MARKER = "not good enough, try this task again: ";

/**
 * A first mate that closes or merges a task, or starts its review or another
 * attempt at it, on the captain's words, by the id they name, and says one line once the command answered.
 * A reviewer the review starts stays at work.
 */
export const savedAsks: Scenario =
  () =>
  ({ isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (!wantsStream) return undefined;
    if (!isFirstmate) return { held: true };
    if (hasToolResults) return undefined;
    const named = (marker: string) =>
      latestUserTail.split(marker)[1]?.match(/^[\w-]+/)?.[0] as string | undefined;
    const closes = named(SAVED_CLOSE_MARKER);
    if (closes)
      return {
        calls: [
          {
            name: "settle_task",
            args: {
              task_id: closes,
              mode: "done",
              why: "finished",
              evidence: "The export opens in a spreadsheet.",
              closing_sentence: "The export is done.",
            },
          },
        ],
      };
    const merges = named(SAVED_MERGE_MARKER);
    if (merges)
      return {
        calls: [
          {
            name: "settle_task",
            args: { task_id: merges, mode: "land", closing_sentence: "The legend is merged." },
          },
        ],
      };
    const replaces = named(SAVED_REPLACE_MARKER);
    if (replaces)
      return {
        calls: [
          {
            name: "spawn_crewmate",
            args: {
              title: "Keep the legend inside the chart",
              goal: "The legend stays inside the chart at every width.",
              user_words: "not good enough, try this task again",
              repo_id: "repo-ledger",
              shape: { kind: "fix", escalate_from: replaces },
            },
          },
        ],
      };
    const reviews = named(SAVED_REVIEW_MARKER);
    if (!reviews) return undefined;
    return {
      calls: [
        {
          name: "spawn_crewmate",
          args: {
            title: "Review the export",
            goal: "The export's change is reviewed.",
            user_words: "start the review",
            repo_id: "repo-ledger",
            shape: { review_of: reviews },
          },
        },
      ],
    };
  };

import type { Scenario } from "../mockProvider";

/**
 * A Claude crewmate that hands a piece of its work to a helper (docs/claude-client.md, "What a
 * crewmate's helper is given"): a commission whose title carries this phrase starts one with the
 * client's Agent tool, and reports once the helper's answer comes back.
 */
export const CLAUDE_HELPER_MARKER = "with a helper";
export const CLAUDE_HELPER_PROMPT = "Count the bolts on the port side.";
export const CLAUDE_HELPER_SUMMARY = "Counted the bolts: twenty, all tight.";

/** The helper's own request: its conversation opens with the prompt its crewmate wrote. */
export function isHelperRequest(body: string): boolean {
  const { messages } = JSON.parse(body) as { messages?: unknown[] };
  return JSON.stringify(messages?.[0] ?? null).includes(CLAUDE_HELPER_PROMPT);
}

export const claudeCrewHelpers: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream, hasToolResults, anthropicMessages }) => {
    if (isFirstmate || !wantsStream || !anthropicMessages) return undefined;
    if (isHelperRequest(body)) return { text: "Ten bolts on the port side, all tight." };
    if (!body.includes(CLAUDE_HELPER_MARKER)) return undefined;
    if (body.includes(CLAUDE_HELPER_SUMMARY)) return { text: "done" };
    if (hasToolResults)
      return {
        calls: [
          {
            name: "bash",
            args: {
              command: `infinitary-task-axi report --text '${CLAUDE_HELPER_SUMMARY}' --summary '${CLAUDE_HELPER_SUMMARY}'`,
            },
          },
        ],
      };
    return {
      calls: [
        {
          name: "Agent",
          args: {
            description: "Count the port side",
            prompt: CLAUDE_HELPER_PROMPT,
            subagent_type: "general-purpose",
            run_in_background: false,
          },
        },
      ],
    };
  };

import { describe, expect, it } from "vitest";
import {
  type ClaudeHelperRulesHooks,
  claudeHelperRulesHooks,
  HELPER_DIRECTIONS_UNREAD,
  HELPER_PART_CHARACTERS,
  helperParts,
  KEPT_DIRECTIONS_BYTES,
} from "./claudeHelperRules";

/**
 * The rule, checked over every case up to the bounds below: each helper is
 * given every text that reaches its crewmate exactly once, whole and in the
 * order that ranks them, and a helper that holds a text already is not given
 * it again (docs/claude-client.md, "What a crewmate's helper is given").
 */

const FILES = {
  instructions: { path: "AGENTS.md", content: "PROJECT" },
  skippedText: "SKIPPED",
  personalInstructions: "PERSONAL",
};
const KEYS = ["instructions", "skippedText", "personalInstructions"] as const;
const MARKS = { instructions: "PROJECT", skippedText: "SKIPPED", personalInstructions: "PERSONAL" };

/** What one start of a helper is given: the client asks every hook of it at once. */
async function given(
  { starts: hooks }: ClaudeHelperRulesHooks,
  agent = "a1",
  type = "general-purpose",
) {
  const input = { hook_event_name: "SubagentStart", agent_id: agent, agent_type: type } as never;
  const signal = new AbortController().signal;
  const answers = await Promise.all(hooks.map((hook) => hook(input, undefined, { signal })));
  return answers.flatMap((answer) => {
    const output = (answer as { hookSpecificOutput?: { additionalContext?: string } })
      .hookSpecificOutput;
    return output?.additionalContext === undefined ? [] : [output.additionalContext];
  });
}

/** The prompt a call of the Agent tool starts a helper of `type` with. */
async function prompted({ calls }: ClaudeHelperRulesHooks, type?: string) {
  const tool_input = { description: "Read", prompt: "PROMPT", subagent_type: type };
  const input = { hook_event_name: "PreToolUse", tool_name: "Agent", tool_input } as never;
  const answer = await calls[0]?.(input, undefined, { signal: new AbortController().signal });
  const output = (answer as { hookSpecificOutput?: { updatedInput?: typeof tool_input } })
    ?.hookSpecificOutput;
  if (!output?.updatedInput) return "PROMPT";
  expect(output.updatedInput).toMatchObject({ description: "Read", subagent_type: type });
  return output.updatedInput.prompt;
}

/** What the client is told as it summarizes a conversation, `agent`'s or, unnamed, one it does not say whose. */
async function folding({ folds }: ClaudeHelperRulesHooks, agent?: string, type?: string) {
  const input = { hook_event_name: "PreCompact", agent_id: agent, agent_type: type } as never;
  const signal = new AbortController().signal;
  const answers = await Promise.all(folds.map((hook) => hook(input, undefined, { signal })));
  const parts = answers.map((answer) => (answer as { systemMessage?: string }).systemMessage ?? "");
  for (const part of parts) expect(part.length).toBeLessThanOrEqual(HELPER_PART_CHARACTERS);
  return parts.join("");
}

const marksIn = (text: string) =>
  text.match(/PROMPT|RULES|STANDING-\w+|PROJECT|SKIPPED|PERSONAL/g)?.join(" ") ?? "";

describe("what a helper is given", () => {
  it("is every text present, once, in order, and for a resumed helper only directions that changed", async () => {
    const standings = [undefined, "STANDING-A", "STANDING-B"];
    for (let set = 0; set < 1 << KEYS.length; set++) {
      const keys = KEYS.filter((_, bit) => set & (1 << bit));
      const project = Object.fromEntries(keys.map((key) => [key, FILES[key]]));
      const files = keys.map((key) => MARKS[key]);
      expect(marksIn((await given(claudeHelperRulesHooks(undefined, project))).join())).toBe(
        files.join(" "),
      );
      for (const first of standings)
        for (const then of standings) {
          let standing = first;
          const hooks = claudeHelperRulesHooks(
            { rules: "RULES", directions: () => standing },
            project,
          );
          const name = `${files.join("+")} ${first} ${then}`;
          const whole = (now?: string) => ["RULES", ...(now ? [now] : []), ...files].join(" ");
          expect(await given(hooks, "f1", "fork"), name).toEqual([]);
          expect(marksIn((await given(hooks)).join()), name).toBe(whole(first));
          for (const type of [undefined, "fork", "general-purpose"])
            expect(await prompted(hooks, type), name).toBe("PROMPT");
          for (const type of ["web-fetch", "Web Fetch", "web_fetch"])
            expect(marksIn(await prompted(hooks, type)), name).toBe(`PROMPT ${whole(first)}`);
          standing = then;
          expect(marksIn((await given(hooks, "a2")).join()), name).toBe(whole(then));
          const resumed = await given(hooks);
          if (first === then) expect(resumed, name).toEqual([]);
          else expect(marksIn(resumed.join()), name).toBe(then ?? "");
          expect(resumed.length, name).toBe(first === then ? 0 : 1);
        }
    }
  });

  it("says the directions are unread when their first read fails or hangs, and keeps the last read after one", async () => {
    const unanswered: AbortSignal[] = [];
    for (const fail of [
      () => Promise.reject(new Error("away")),
      (signal: AbortSignal) => {
        unanswered.push(signal);
        return new Promise<never>(() => {});
      },
    ]) {
      let read: (signal: AbortSignal) => string | Promise<string> = fail;
      const hooks = claudeHelperRulesHooks(
        { rules: "RULES", directions: (signal) => read(signal) },
        undefined,
        false,
        1,
      );
      expect((await given(hooks, "a1")).join()).toContain(HELPER_DIRECTIONS_UNREAD);
      read = () => "STANDING-A";
      expect(marksIn((await given(hooks, "a2")).join())).toBe("RULES STANDING-A");
      read = fail;
      expect(marksIn((await given(hooks, "a3")).join())).toBe("RULES STANDING-A");
    }
    // A request no helper waits for any more is ended.
    expect(unanswered.map((signal) => signal.aborted)).toEqual([true, true]);
  });
});

describe("what a helper's summary is told to keep", () => {
  it("is the rules, the directions as they stand and the files to read again, and nothing before a helper starts, for a fork or for a crewmate the client tells apart", async () => {
    // The longest kept whole and one byte more, in letters of three bytes each.
    const most = `STANDING-MOST${"规".repeat((KEPT_DIRECTIONS_BYTES - 15) / 3)}..`;
    const long = `${most}.`;
    // Lines that leave every part of the answer half empty.
    const lines = `STANDING-LINE${`\n${"x".repeat(4_600)}`.repeat(13)}`;
    for (let set = 0; set < 1 << KEYS.length; set++) {
      const keys = KEYS.filter((_, bit) => set & (1 << bit));
      const project = {
        ...Object.fromEntries(keys.map((key) => [key, FILES[key]])),
        ...(keys.includes("personalInstructions") ? { personalInstructionsPath: "/me.md" } : {}),
      };
      for (const standing of [undefined, "STANDING-A", most, lines, long])
        for (const starts of ["web-fetch", "general-purpose"]) {
          const name = `${keys.join("+")} ${standing?.slice(0, 13)} ${standing === long} ${starts}`;
          let now: string | undefined = "STANDING-OLD";
          const hooks = claudeHelperRulesHooks({ rules: "RULES", directions: () => now }, project);
          expect(await folding(hooks), name).toBe("");
          // A named helper's is told even where its start was asked before the client was attached again.
          expect(await folding(hooks, "a0", starts), name).toContain("RULES");
          if (starts === "web-fetch") await prompted(hooks, starts);
          else await given(hooks);
          now = standing;
          expect(await folding(hooks, "f1", "fork"), name).toBe("");
          const told = await folding(hooks, "a1", starts);
          const kept = [
            "RULES",
            ...(standing && standing !== long ? [standing.slice(0, 13).trim()] : []),
            ...(keys.includes("skippedText") ? ["SKIPPED"] : []),
          ];
          expect(marksIn(told), name).toBe(kept.join(" "));
          expect(told.includes(standing ?? ""), name).toBe(standing !== long);
          expect(told.endsWith("</rules>"), name).toBe(true);
          expect(told.includes("directions are too long"), name).toBe(standing === long);
          expect(told.includes("AGENTS.md at the top"), name).toBe(keys.includes("instructions"));
          for (const mark of ["/me.md", "Crew rules win on delivery"])
            expect(told.includes(mark), name).toBe(keys.includes("personalInstructions"));
          // A client that does not say whose conversation it is hears whom the words are for first.
          const unnamed = await folding(hooks);
          // Where the client names a helper's, an unnamed one is the crewmate's own.
          const naming = claudeHelperRulesHooks(
            { rules: "RULES", directions: () => now },
            project,
            true,
          );
          await given(naming);
          await prompted(naming, "web-fetch");
          expect(await folding(naming), name).toBe("");
          expect(await folding(naming, "a1", starts), name).toBe(told);
          expect(unnamed, name).toMatch(/^What follows is only for a helper's conversation/);
          expect(unnamed.endsWith(told), name).toBe(true);
        }
    }
  });
});

describe("the parts a long text goes in", () => {
  it("join back to the text, each within the limit, and split no character, for every text of up to 7 pieces", () => {
    let texts = [""];
    for (let length = 0; length <= 7; length++) {
      for (const text of texts)
        for (const most of [2, 3, 5]) {
          const parts = helperParts(text, most);
          expect(parts.join("")).toBe(text);
          for (const part of parts) {
            expect(part.length).toBeGreaterThan(0);
            expect(part.length).toBeLessThanOrEqual(most);
            expect(part).not.toMatch(/\p{Surrogate}/u);
          }
        }
      texts = texts.flatMap((text) => ["a", "\n", "🧭"].map((piece) => text + piece));
    }
  });

  it("stay under the client's limit with their numbers, and number every one", async () => {
    const content = "A rule to follow.\n".repeat(20_000);
    const hooks = claudeHelperRulesHooks(
      { rules: "RULES" },
      { instructions: { path: "AGENTS.md", content } },
    );
    const parts = await given(hooks);
    expect(parts.length).toBeGreaterThan(content.length / HELPER_PART_CHARACTERS);
    for (const [index, part] of parts.entries()) {
      expect(part.length).toBeLessThan(10_000);
      expect(part).toMatch(
        new RegExp(`^\\[The rules you work by, part ${index + 1} of ${parts.length}\\.`),
      );
    }
    expect(parts.map((part) => part.slice(part.indexOf("\n") + 1)).join("")).toContain(content);
  });
});

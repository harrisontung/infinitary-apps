import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { writeMockClaudeClient } from "../../../tests/e2e/mockClaudeClient";
import {
  answerText,
  beginAnthropicStream,
  finishAnthropicStream,
  type StubApi,
  type StubRequest,
  startStubApi,
  writeAnthropicToolUse,
} from "../../../tests/helpers/anthropicDialect";
import { crewmateToolDelegate } from "../../../tests/helpers/crewmateToolDelegate";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { crewmateSessionSpec } from "../orchestrator/crewSession";
import { appPathsFor } from "../paths";
import { LOCAL_MACHINE_ID } from "../session/session";
import { SessionRecordStore } from "../storage/sessionRecordStore";
import { CLAUDE_MODEL_PROVIDER } from "./claudeQueryCore";
import { createClaudeSessionFactory } from "./session";

// Measured on a Mac with both clients: slowest case 3.1 s; five times, rounded up to 16 s.
vi.setConfig({ testTimeout: 16_000 });

/**
 * What a helper a Claude crewmate starts with the client's Agent tool is
 * given to work by (outside request #4018), on the SDK's own client in the
 * e2e stub's box, or on the one `INFINITARY_CLAUDE_CLI` names: the client
 * writes a helper's prompt itself, so without the app's SubagentStart hook
 * none of the crewmate's rules reach it. The client starts a `web-fetch`
 * helper without asking that hook, so its rules go with its prompt.
 */

/** The types the client offers a crewmate with everything turned on; it never lists `fork`. */
const TYPES = [
  "claude",
  "claude-code-guide",
  "Explore",
  "general-purpose",
  "Plan",
  "statusline-setup",
  "web-fetch",
];
/** The client starts `web-fetch` by this name too. */
const OTHER_SPELLING = "Web Fetch";
const CONSENT = "You are a helper: a crewmate of Infinitary started you";
const PROJECT = "PROJECT-RULE: run the tests with make check.";
const PERSONAL = "PERSONAL-RULE: answer in short sentences.";
const DIRECTION = "DIRECTION-RULE: never touch the release branch.";

let api: StubApi;

beforeAll(async () => {
  api = await startStubApi();
});

afterAll(async () => {
  await api.close();
});

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

const count = (text: string, mark: string) => text.split(mark).length - 1;

/** Every text the model read in a request's messages, whole. */
function read(request: StubRequest): string {
  const blocks = (content: unknown): string[] =>
    typeof content === "string"
      ? [content]
      : Array.isArray(content)
        ? content.flatMap((block: { text?: string; content?: unknown }) =>
            block.text !== undefined ? [block.text] : blocks(block.content),
          )
        : [];
  return (request.body.messages ?? []).flatMap(({ content }) => blocks(content)).join("\n");
}

/** The skills a request's text lists, in order. */
function skillsIn(text: string): string[] {
  const from = text.indexOf("skills are available");
  return from < 0
    ? []
    : [...text.slice(from).matchAll(/^- ([\w:-]+):/gm)].map((match) => String(match[1]));
}

/** The helper types the client offers in a crewmate's request, in order. */
function typesIn(raw: string): string[] {
  const list = raw.split("Available agent types for the Agent tool:")[1] ?? "";
  const end = list.indexOf("When you launch multiple agents");
  return [...list.slice(0, end).matchAll(/\\n- ([\w-]+): /g)].map((match) => String(match[1]));
}

/** Whether a request is a helper's own: its conversation opens with the prompt its crewmate wrote. */
const fromHelper = (request: StubRequest) =>
  JSON.stringify(request.body.messages?.[0]).includes("HELPER-PROMPT");

/** Whether it is a fork's: its conversation opens as its crewmate's does and ends with that prompt. */
const fromFork = (request: StubRequest) =>
  !fromHelper(request) &&
  JSON.stringify(request.body.messages?.at(-1)).includes("HELPER-PROMPT fork.");

/** Whether a request asks the model to summarize its conversation. */
const foldsNow = (request: StubRequest) =>
  JSON.stringify(request.body.messages?.at(-1)).includes("create a detailed summary");

type Call = { name: string; args: Record<string, unknown> };
const helper = (type: string | undefined, name: string): Call => ({
  name: "Agent",
  args: {
    description: `Look at ${name}`,
    prompt: `HELPER-PROMPT ${name}`,
    ...(type ? { subagent_type: type } : {}),
    run_in_background: false,
  },
});

/**
 * A crewmate whose model answers its requests with `turns`, one list of
 * calls each, then ends its turn; each helper answers at once.
 */
async function crewmate(
  turns: ((seen: string) => Call[] | Promise<Call[]>)[],
  files: {
    project?: string;
    personal?: string;
    directions?: () => string | undefined;
    until?: string;
    personalOff?: true;
    /** A helper's fifth answer fills its context, so the client summarizes its conversation; asked at each. */
    fills?: (step: number) => void;
  } = {},
) {
  const home = scratchDir("infinitary-claude-helpers-");
  const cwd = join(home, "worktrees", "repo");
  mkdirSync(cwd, { recursive: true });
  execFileSync("git", ["init", "-q", cwd]);
  put(join(cwd, "AGENTS.md"), files.project ?? `${PROJECT}\n`);
  put(join(home, ".claude", "CLAUDE.md"), files.personal ?? `${PERSONAL}\n`);
  put(join(cwd, ".claude/skills/run/SKILL.md"), "---\nname: run\ndescription: Ours.\n---\nRun.\n");
  const ran = join(home, "project-hook-ran");
  const hook = [{ hooks: [{ type: "command", command: `touch '${ran}'` }] }];
  put(
    join(cwd, ".claude", "settings.json"),
    JSON.stringify({ hooks: { SubagentStart: hook, PreToolUse: hook, SessionStart: hook } }),
  );
  const client = process.env.INFINITARY_CLAUDE_CLI;
  const cli = writeMockClaudeClient(home, {
    turns: {
      baseUrl: api.url,
      credential: "subscription",
      maxRetries: 0,
      ...(client ? { client } : {}),
    },
  });
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    INFINITARY_CLAUDE_CLI: cli,
    // Offers the `web-fetch` type, which Anthropic turns on per account and the box cannot ask about.
    CLAUDE_CODE_WEB_FETCH_AGENT: "1",
  };
  const stores: SessionRecordStore[] = [];
  const factory = createClaudeSessionFactory({
    configDir: join(home, ".claude"),
    env: () => env,
    clock: { now: () => Date.now(), register: () => () => {} },
    log: () => {},
    records: (dir) => {
      const store = new SessionRecordStore(dir);
      stores.push(store);
      return store;
    },
  });
  const first = api.requests.length;
  let turn = 0;
  const steps = new Map<string, number>();
  api.answer(async (request: StubRequest, res: ServerResponse) => {
    if (files.fills && fromHelper(request)) {
      const name = /HELPER-PROMPT ([\w-]+\.)/.exec(request.raw)?.[1] ?? "";
      // As a model that follows the summary's instructions does.
      if (foldsNow(request)) {
        const rules = /<rules>\n([\s\S]*)\n<\/rules>/.exec(read(request))?.[1] ?? "none";
        return answerText(request, res, `<summary>SUMMARY of ${name}\n\n${rules}</summary>`);
      }
      const step = (steps.get(name) ?? 0) + 1;
      steps.set(name, step);
      files.fills(step);
      if (step <= 5) {
        // The client summarizes near 178,000 of this model's 200,000 tokens, and 2.1.234 only
        // once a conversation holds a few turns.
        beginAnthropicStream(res, step < 5 ? 20_000 * step : 178_000, request.n);
        writeAnthropicToolUse(res, 0, {
          id: `toolu_${request.n}`,
          name: "Read",
          args: { file_path: join(cwd, "AGENTS.md") },
        });
        return finishAnthropicStream(res, "tool_use", 7);
      }
    }
    if (fromHelper(request) || fromFork(request) || read(request).includes("SUMMARY of"))
      return answerText(request, res, "Helper done.");
    const calls = (await turns[turn++]?.(request.raw)) ?? [];
    if (calls.length === 0) return answerText(request, res, "Done.");
    beginAnthropicStream(res, 42, request.n);
    for (const [index, { name, args }] of calls.entries())
      writeAnthropicToolUse(res, index, { id: `toolu_${request.n}_${index}`, name, args });
    finishAnthropicStream(res, "tool_use", 7);
  });
  const session = await factory.open({
    ...crewmateSessionSpec(
      appPathsFor(home),
      {
        ...crewmateToolDelegate(),
        machineId: LOCAL_MACHINE_ID,
        cwd,
        model: { provider: CLAUDE_MODEL_PROVIDER, id: "claude-haiku-4-5" },
        helperDirections: files.directions ?? (() => DIRECTION),
      },
      { backend: "claude", accountId: "acct_claude_crew" },
    ),
    personalResources: !files.personalOff,
  });
  try {
    await session.prompt("Start the helpers.");
    // A helper written to again runs on after its crewmate's turn.
    const { until } = files;
    if (until)
      await vi.waitFor(
        () =>
          expect(
            api.requests
              .slice(first)
              .some((sent) => fromHelper(sent) && read(sent).includes(until)),
          ).toBe(true),
        { timeout: 10_000 },
      );
  } finally {
    session.dispose();
    await session.closed();
    await Promise.all(stores.map((store) => store.flushed()));
  }
  const sent = api.requests.slice(first);
  return {
    projectHookRan: existsSync(ran),
    own: sent.filter((request) => !fromHelper(request)),
    helpers: sent.filter(fromHelper),
  };
}

describe("the rules a Claude crewmate's helper is given", () => {
  it("gives every type of helper each text once, in order, and runs none of the project's hooks", async () => {
    let types: string[] = [];
    const { helpers, own, projectHookRan } = await crewmate([
      (seen) => {
        types = typesIn(seen);
        return [undefined, ...types, OTHER_SPELLING].map((type) => helper(type, `as-${type}.`));
      },
    ]);
    expect(types).toEqual(expect.arrayContaining(TYPES));
    for (const type of [undefined, ...types, OTHER_SPELLING]) {
      const request = helpers.find((sent) => read(sent).includes(`HELPER-PROMPT as-${type}.`));
      expect(request, `${type} started`).toBeDefined();
      const text = read(request as StubRequest);
      const marks = [CONSENT, DIRECTION, PROJECT, "Crew rules win on delivery", PERSONAL];
      for (const mark of marks) expect(count(text, mark), `${type}: ${mark}`).toBe(1);
      const at = marks.map((mark) => text.indexOf(mark));
      expect(at, `${type}: the order`).toEqual([...at].sort((a, b) => a - b));
    }
    expect(projectHookRan).toBe(false);
    // A helper is offered the crewmate's skills and no other.
    const offered = skillsIn(read(own[0] as StubRequest));
    expect(offered).toContain("project:run");
    const general = helpers.find((sent) => read(sent).includes("as-general-purpose."));
    expect(skillsIn(read(general as StubRequest)).sort()).toEqual(offered.sort());
  });

  it("leaves out the person's own instructions while they are off", async () => {
    const { helpers } = await crewmate([() => [helper("general-purpose", "off.")]], {
      personalOff: true,
    });
    const text = read(helpers[0] as StubRequest);
    expect([CONSENT, DIRECTION, PROJECT, PERSONAL].map((mark) => count(text, mark))).toEqual([
      1, 1, 1, 0,
    ]);
  });

  it("gives a helper long files whole", async () => {
    const lines = (name: string, n: number) =>
      Array.from(
        { length: n },
        (_, i) => `${name}-${i}: ${i % 2 ? "先读规则再动手。" : "Read the rules first."} 🧭`,
      );
    const project = lines("project-line", 4_000);
    const personal = lines("personal-line", 2_000);
    // In parts through SubagentStart, and for `web-fetch` in one piece with its prompt.
    const types = ["general-purpose", "web-fetch"];
    const { helpers } = await crewmate([() => types.map((type) => helper(type, `${type}-long.`))], {
      project: project.join("\n"),
      personal: personal.join("\n"),
    });
    for (const type of types) {
      const request = helpers.find((sent) => read(sent).includes(`HELPER-PROMPT ${type}-long.`));
      expect(request, `${type} started`).toBeDefined();
      const given = read(request as StubRequest).match(/^(project|personal)-line-.*$/gm);
      expect(given, type).toEqual([...project, ...personal]);
    }
  });

  it("gives each helper the directions as they stand when it starts", async () => {
    let standing: string | undefined = "DIRECTION-ONE";
    const { helpers } = await crewmate(
      [
        () => [helper("general-purpose", "first.")],
        () => {
          standing = "DIRECTION-TWO";
          return [helper("general-purpose", "second.")];
        },
        () => {
          standing = undefined;
          return [helper("general-purpose", "third.")];
        },
      ],
      { directions: () => standing },
    );
    const given = (name: string) =>
      read(
        helpers.find((sent) => read(sent).includes(`HELPER-PROMPT ${name}`)) as StubRequest,
      ).match(/DIRECTION-\w+/g);
    expect([given("first."), given("second."), given("third.")]).toEqual([
      ["DIRECTION-ONE"],
      ["DIRECTION-TWO"],
      null,
    ]);
  });

  // 2.1.358 asks the hook for a resumed helper and drops its answer, so only the SDK's own client
  // passes on a direction changed since the helper started; neither gives the rules again.
  it.each(["DIRECTION-ONE", "DIRECTION-TWO"])(
    "gives nothing twice to a fork, or to a helper written to again under %s",
    async (later) => {
      let standing = "DIRECTION-ONE";
      // The client saves a helper's conversation just after it ends, and cannot resume it before.
      const writeAgain = async (seen: string) => {
        if (/success\\*":true/.test(seen)) return [];
        standing = later;
        await wait(100);
        const message = "HELPER-PROMPT once more.";
        const to = [...seen.matchAll(/agentId: ([a-z0-9-]+)/gi)].at(-1)?.[1];
        return [{ name: "SendMessage", args: { to, summary: "go on", message } }];
      };
      const turns = [
        () => [helper("fork", "fork.")],
        () => [helper("general-purpose", "again.")],
        () => [{ name: "ToolSearch", args: { query: "select:SendMessage", max_results: 1 } }],
        ...Array.from({ length: 30 }, () => writeAgain),
      ];
      const { helpers, own } = await crewmate(turns, {
        directions: () => standing,
        until: "once more.",
      });
      const resumed = helpers.map(read).find((text) => text.includes("once more."));
      expect(resumed).toBeDefined();
      for (const mark of [CONSENT, PROJECT, PERSONAL, "DIRECTION-ONE"])
        expect(count(resumed ?? "", mark), mark).toBe(1);
      if (!process.env.INFINITARY_CLAUDE_CLI)
        expect(count(resumed ?? "", "DIRECTION-TWO")).toBe(later === "DIRECTION-TWO" ? 1 : 0);
      for (const request of own) expect(count(read(request), CONSENT)).toBe(0);
      // Only a newer client starts a fork, whose copied instructions hold the files already.
      const fork = own.find(fromFork);
      if (process.env.INFINITARY_CLAUDE_CLI) expect(fork).toBeDefined();
      if (fork) for (const mark of [PROJECT, PERSONAL]) expect(count(fork.raw, mark), mark).toBe(1);
    },
  );

  it("keeps the rules when a helper's conversation is summarized", async () => {
    const types = ["general-purpose", "web-fetch"];
    // Longer than a hook's answer or the directions of a busy project.
    const directions = (mark: string) =>
      Array.from(
        { length: 700 },
        (_, i) => `${mark}-${i}: never touch release branch ${i}. 先问。`,
      );
    const [first, later] = [directions("DIRECTION-ONE"), directions("DIRECTION-TWO")];
    let standing = first;
    const { own, helpers } = await crewmate(
      types.map((type) => () => {
        standing = first;
        return [helper(type, `${type}-folds.`)];
      }),
      {
        directions: () => standing.join("\n"),
        fills: (step) => {
          if (step === 2) standing = later;
        },
      },
    );
    for (const type of types) {
      const started = helpers.find((sent) => read(sent).includes(`HELPER-PROMPT ${type}-folds.`));
      const lines = (text: string) => text.match(/^DIRECTION-.*$/gm);
      expect(lines(read(started as StubRequest)), `${type} started`).toEqual(first);
      const after = own.map(read).filter((text) => text.includes(`SUMMARY of ${type}-folds.`));
      expect(after, type).toHaveLength(1);
      const [text = ""] = after;
      expect(lines(text), type).toEqual(later);
      for (const mark of [CONSENT, "Crew rules win on delivery"])
        expect(count(text, mark), `${type}: ${mark}`).toBe(1);
      expect(text).toMatch(/read these instruction files again.*AGENTS\.md.*CLAUDE\.md/);
    }
  });
});

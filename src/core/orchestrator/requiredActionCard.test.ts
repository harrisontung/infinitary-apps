import type { CaptainAction, RequiredAction, StepLastRun } from "@shared/requiredActions";
import { TERMINAL_HERE_OP, TERMINAL_STEP_OP } from "@shared/terminalStep";
import { describe, expect, it } from "vitest";
import { type TerminalStepReads, terminalStepFor } from "../connection/terminalStepCompatibility";
import {
  REQUIRED_ACTION_HERE,
  REQUIRED_ACTION_TERMINAL,
  requiredActionCard,
} from "./requiredActionCard";

// The #399 plan (docs/required-actions.md, "A step that runs in your
// terminal"): a step's card draws its command whole in mono with Copy (the
// #501 plan: the block marked data-inf-copy, whose Copy the card frame draws), the
// computers where Run in Terminal opens it, its folder and version, and the
// button carries the step's task, generation and computers. INF-14990, the
// captain's choice "every step with a command also gets 'I ran it myself'":
// one completion button with those words beside Run in Terminal, whichever
// completes the step. INF-19812, the captain's choices: Run here leads, and a
// step that goes on after its command asks for the rest once it succeeded.

const COMMAND = "cd ~/nix-config\nsudo darwin-rebuild switch --flake '.#my-mac' && echo <done>";
const VERSION = "0123456789abcdef0123456789abcdef01234567";

function step(completion: RequiredAction["completion"]): CaptainAction {
  return {
    requirements: [
      {
        source: "source-1",
        offer: "offer-1",
        action: {
          id: "rebuild",
          target: "this Mac",
          title: "Rebuild this Mac's system",
          consequence: "Until then this Mac keeps its old system.",
          instructions: ["Press Run in Terminal and then Return."],
          criterion: "darwin-rebuild exits with status 0.",
          prerequisites: [],
          completion,
          terminal: {
            command: COMMAND,
            on: ["this-mac", "dev-1"],
            folder: "/Users/sam/nix-config",
            version: VERSION,
          },
        },
      },
    ],
    generation: 3,
    state: "ready",
    cardId: "card-rebuild",
    presentedGeneration: 3,
    activatedAt: 1,
  };
}

const NAMES: Record<string, string> = { "this-mac": "Studio", "dev-1": "Build box" };

function card(completion: RequiredAction["completion"], lastRun?: StepLastRun) {
  const action = { ...step(completion), ...(lastRun ? { lastRun } : {}) };
  return requiredActionCard("task-1", action, 10, {
    filedFrom: () => "INF-1",
    computerName: (id) => NAMES[id] ?? id,
  });
}

describe("a terminal step's card", () => {
  it("draws the command whole in mono, escaped, with Copy, where to press, its folder and version", () => {
    const { body } = card({ kind: "terminal" });
    expect(body).toContain(
      `<pre class="inf-mono" data-inf-copy>cd ~/nix-config\nsudo darwin-rebuild switch --flake '.#my-mac' &amp;&amp; echo &lt;done&gt;</pre>`,
    );
    expect(body).not.toContain("<button");
    expect(body).not.toContain("<script");
    expect(body).toContain(
      "Press Run here in Infinitary on a computer to run it in this card, or Run in Terminal on Studio, Build box.",
    );
    expect(body).toContain("In the folder /Users/sam/nix-config");
    expect(body).toContain(`At version ${VERSION}, with nothing uncommitted`);
    expect(body).toContain(
      "The step completes when the command exits with status 0, or when you choose I ran it myself.",
    );
    expect(body).not.toContain("Your confirmation runs nothing.");
  });

  it("makes Run here the default of a step its exit completes, with Run in Terminal and I ran it myself beside it", () => {
    const { actions } = card({ kind: "terminal" });
    const run = actions.find((action) => action.id === REQUIRED_ACTION_TERMINAL);
    expect(run).toMatchObject({ label: "Run in Terminal", variant: "secondary" });
    expect(run?.default).toBeUndefined();
    expect(actions.find((action) => action.id === REQUIRED_ACTION_HERE)).toMatchObject({
      label: "Run here",
      default: true,
      variant: "primary",
      effect: { kind: "host", op: TERMINAL_HERE_OP },
    });
    expect(run?.effect).toEqual({
      kind: "host",
      op: TERMINAL_STEP_OP,
      arg: JSON.stringify({ task: "task-1", generation: 3, on: ["this-mac", "dev-1"] }),
    });
    const confirm = actions.find((action) => action.id === "confirm");
    expect(confirm).toMatchObject({ label: "I ran it myself", variant: "secondary" });
    expect(confirm?.default).toBeUndefined();
    expect(confirm?.effect).toEqual({
      kind: "host",
      op: "confirm-required-action",
      arg: "task-1:3",
    });
    expect(actions.map((action) => action.id)).toEqual([
      "defer",
      "failed",
      "confirm",
      REQUIRED_ACTION_TERMINAL,
      REQUIRED_ACTION_HERE,
    ]);
  });

  it("runs the command first on a step the captain confirms by hand, with the same one button, I ran it myself", () => {
    const { actions, body } = card({ kind: "manual", label: "I rebuilt it" });
    expect(actions.map((action) => [action.label, action.default === true])).toEqual([
      ["Not now", false],
      ["It failed", false],
      ["I ran it myself", false],
      ["Run in Terminal", false],
      ["Run here", true],
    ]);
    expect(body).toContain("Your confirmation runs nothing.");
  });
});

// docs/required-actions.md, "The last run".
describe("a terminal step's card after its command ran", () => {
  const ran = (over: Partial<StepLastRun> = {}): StepLastRun => ({
    runId: "run-1",
    computer: "dev-1",
    at: Date.UTC(2026, 11, 30, 12),
    exit: 3,
    output: "building <all>\nerror: no flake",
    ...over,
  });
  const labels = (read: { actions: { label: string; default?: boolean }[] }) =>
    read.actions.map((action) => [action.label, action.default === true]);

  it("shows where and when it ran, its exit status and its last lines with Copy, and keeps the buttons", () => {
    const fresh = card({ kind: "terminal" });
    const { body, actions } = card({ kind: "terminal" }, ran());
    const block = body.slice(0, body.indexOf("</section>"));
    expect(block).toContain("The last run exited with status 3.");
    expect(block).toContain("Build box");
    expect(block).toContain("2026");
    expect(block).toContain(
      '<pre class="inf-mono" data-inf-copy>building &lt;all&gt;\nerror: no flake</pre>',
    );
    expect(actions).toEqual(fresh.actions);
    expect(body.endsWith(fresh.body)).toBe(true);
  });

  it.each([
    ["no-terminal", "No terminal opened on Build box"],
    ["closed", "the terminal closed before you pressed Return"],
    ["folder-edits", "uncommitted edits"],
    [undefined, "The result did not come back from Build box"],
  ] as const)("says why nothing ran: %s", (notRun, words) => {
    const { exit: _exit, output: _output, ...bare } = ran();
    const { body } = card({ kind: "terminal" }, { ...bare, ...(notRun ? { notRun } : {}) });
    const block = body.slice(0, body.indexOf("</section>"));
    expect(block).toContain(words);
    expect(block).not.toContain("<pre");
  });

  it("asks for what is left once the command of a step that goes on exited 0, with Run again beside it", () => {
    const manual = { kind: "manual", label: "I turned it on" } as const;
    const done = card(manual, ran({ exit: 0, succeeded: true }));
    expect(labels(done)).toEqual([
      ["Not now", false],
      ["It failed", false],
      ["Run again", false],
      ["Run again", false],
      ["I turned it on", true],
    ]);
    expect(done.body).toContain("I turned it on");
    expect(done.body).not.toContain("Press Run here in Infinitary");
    // One Run again in each window: the card's own terminal where it draws one.
    const at = (reads: TerminalStepReads) =>
      (terminalStepFor(done, reads) as ReturnType<typeof card>).actions
        .filter((action) => action.label === "Run again")
        .map((action) => action.id);
    expect(at({ reads: true, here: ["this-mac"], inCard: true })).toEqual([REQUIRED_ACTION_HERE]);
    expect(at({ reads: true, here: ["this-mac"] })).toEqual([REQUIRED_ACTION_TERMINAL]);
    expect(at({ reads: true, here: [] })).toEqual([]);
  });

  it("keeps a failed run of a step that goes on asking for the command", () => {
    const manual = { kind: "manual", label: "I turned it on" } as const;
    expect(labels(card(manual, ran()))).toEqual(labels(card(manual)));
  });

  it("keeps the crew's browser first on a step that names a website", () => {
    const action = step({ kind: "manual", label: "I turned it on" });
    const entry = action.requirements[0];
    if (!entry) throw new Error("no requirement");
    entry.action.site = "github.com";
    for (const last of [undefined, ran({ exit: 0, succeeded: true })]) {
      const { actions } = requiredActionCard(
        "task-1",
        { ...action, ...(last ? { lastRun: last } : {}) },
        10,
      );
      expect(actions.filter((one) => one.default).map((one) => one.id)).toEqual(["crew-browser"]);
    }
  });
});

describe("a terminal step's card as each window and phone reads it", () => {
  // docs/required-actions.md, "The card": Run in Terminal only where it would
  // open, I ran it myself everywhere, so a step run by hand finishes from any of them.
  const WHERE: [string, TerminalStepReads, string[]][] = [
    [
      "Infinitary's window on a named computer",
      { reads: true, here: ["this-mac"], inCard: true },
      ["confirm", REQUIRED_ACTION_TERMINAL, REQUIRED_ACTION_HERE],
    ],
    [
      "a window on another computer",
      { reads: true, here: ["dev-9"], inCard: true },
      ["confirm", REQUIRED_ACTION_HERE],
    ],
    ["a phone", { reads: true, here: [] }, ["confirm"]],
    ["a window from before terminal steps", { reads: false, here: ["this-mac"] }, ["confirm"]],
  ];

  it.each(WHERE)("%s offers I ran it myself", (_where, reads, completing) => {
    const read = terminalStepFor(card({ kind: "terminal" }), reads) as ReturnType<typeof card>;
    expect(
      read.actions
        .filter((action) => action.id !== "defer" && action.id !== "failed")
        .map((action) => action.id),
    ).toEqual(completing);
    expect(read.actions.find((action) => action.id === "confirm")?.label).toBe("I ran it myself");
  });

  // INF-19812, question 1: Run here leads where it is offered; a window offering one run button leads with that one.
  it.each([
    [{ reads: true, here: ["this-mac"], inCard: true }, REQUIRED_ACTION_HERE, REQUIRED_ACTION_HERE],
    [{ reads: true, here: ["dev-9"], inCard: true }, REQUIRED_ACTION_HERE, REQUIRED_ACTION_HERE],
    [{ reads: true, here: ["this-mac"] }, REQUIRED_ACTION_TERMINAL, REQUIRED_ACTION_TERMINAL],
    [{ reads: true, here: [] }, undefined, "confirm"],
    [{ reads: false, here: ["this-mac"] }, undefined, "confirm"],
  ] as [TerminalStepReads, string | undefined, string][])(
    "%j leads with what it can do",
    (reads, byExit, byHand) => {
      const lead = (completion: RequiredAction["completion"]) =>
        (terminalStepFor(card(completion), reads) as ReturnType<typeof card>).actions
          .filter((action) => action.default)
          .map((action) => action.id);
      expect(lead({ kind: "terminal" })).toEqual(byExit ? [byExit] : []);
      expect(lead({ kind: "manual", label: "I turned it on" })).toEqual([byHand]);
    },
  );
});

/**
 * What an agent is told of each consent a task asks for, over every way one
 * and two of them can stand (outside request #4042). The rules: a consent
 * reads as the captain's yes exactly when their own click gave it and it
 * still stands; and every first mate line to the task's crewmate names
 * exactly the consents the captain has not answered, each one, and no other.
 *
 * Bound: one consent of each kind - a card's marked yes, a validation effect,
 * a live-proof gap and a check's approval - left unasked where its kind
 * records a request first, asked and left open, set aside, answered yes or
 * no, put off, a marked yes pressed by the card's own script, taken off its card, closed by
 * its crewmate or by the app, put off and back again by a button or in words
 * and then left, answered yes or no, or taken off its card,
 * and a marked yes or a check's taken back; an effect answered yes before its
 * version moved or its scenario was reworded, and a request put off and then
 * dropped from the plan or answered yes on another card; then every pair of
 * those ends on two effects, but for a moved version, which moves both, and an
 * answer after a put-off in words. Every case goes through the crew's and the
 * captain's own doors and is read back through the task read, the card read
 * and the words the crewmate's next turn is served.
 */
import type {
  LiveValidation,
  ValidationPermission,
  ValidationScenario,
} from "@shared/liveValidation";
import { describe, expect, it, vi } from "vitest";
import {
  askedOn,
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedProject } from "../workspace/seedProject";
import type { CardRead } from "./cardThreads";
import { approvalStillActs } from "./validationQuestion";

fakeCrewTimersEachTest();

/** Each way a consent can end: what the rule says of it, who gave it that, and whether it still waits for the captain. */
const ENDS = {
  unasked: ["unasked", "nobody yet", true],
  open: ["waiting", "nobody yet", true],
  aside: ["waiting", "nobody yet", true],
  yes: ["yes", "captain", false],
  no: ["declined", "captain", false],
  later: ["put-off", "captain", true],
  script: ["withdrawn", "crewmate", true],
  note: ["withdrawn", "crewmate", true],
  "crewmate's close": ["withdrawn", "crewmate", true],
  "app's close": ["withdrawn", "app", true],
  "taken back": ["taken-back", "captain", false],
  back: ["waiting", "nobody yet", true],
  "back in words": ["waiting", "nobody yet", true],
  "back, then yes": ["not-kept", "captain", false],
  "back, then no": ["declined", "captain", false],
  "back, then note": ["withdrawn", "crewmate", true],
  "back in words, then yes": ["not-kept", "captain", false],
  "back in words, then no": ["declined", "captain", false],
  "yes, then moved": ["lapsed", "captain", false],
  "yes, then reworded": ["lapsed", "captain", false],
  "later, then dropped": ["put-off", "captain", false],
  "later, then answered": ["put-off", "captain", false],
} as const;
type End = keyof typeof ENDS;
type Kind = "marked" | "effect" | "gap" | "check";
type Consent = { kind: Kind; end: End };

/** The ends a kind can reach: a marked yes is its card, so it never waits unasked and a closed or emptied card ends it. The app refuses a script's press of a validation card's yes, and any press on one that came back after a put-off in words. */
const endsOf = (kind: Kind): End[] =>
  (Object.keys(ENDS) as End[]).filter((end) => {
    if (end === "taken back") return kind === "marked" || kind === "check";
    if (end === "script" || end.startsWith("back in words, then")) return kind === "marked";
    if (end === "yes, then moved" || end === "yes, then reworded") return kind === "effect";
    if (end === "later, then dropped") return kind !== "marked";
    if (end === "later, then answered") return kind === "check" || kind === "gap";
    return kind !== "marked" || (end !== "unasked" && !end.endsWith("note"));
  });
const waits = ({ kind, end }: Consent) =>
  ENDS[end][2] && (kind !== "marked" || ENDS[end][0] !== "withdrawn");
/** These consents as they end: the app closes every card of a task still up, an earlier one included. */
const ended = (consents: readonly Consent[]): Consent[] =>
  consents.map((consent, at) =>
    ["open", "aside", "note", "back", "back in words", "back, then note"].includes(consent.end) &&
    consents.slice(at + 1).some((later) => later.end === "app's close")
      ? { ...consent, end: "app's close" }
      : consent,
  );

const EACH = (["marked", "effect", "gap", "check"] as const).flatMap((kind) =>
  endsOf(kind).map((end): Consent[] => [{ kind, end }]),
);
const PAIRED = endsOf("effect").filter(
  (end) => end !== "yes, then moved" && !end.startsWith("back in words, then"),
);
const PAIRS = PAIRED.map((first) =>
  PAIRED.map((second): Consent[] => [
    { kind: "effect", end: first },
    { kind: "effect", end: second },
  ]),
);

const HEAD = "a".repeat(40);
const NEXT_HEAD = "b".repeat(40);
const LINE = "Go on with the steps you were told of.";
const scenarioOf = ({ kind }: Consent, at: number): ValidationScenario => ({
  id: `step-${at}`,
  source: "Run the steps the task names.",
  importance: "required",
  action: `Step ${at} of the work`,
  expected: "The step ends once.",
  adverse: "It starts twice.",
  environment: "The person's own host",
  signal: "One line in the log",
  boundary: "The person's own host",
  ...(kind === "check" ? { resources: "The person's own host", cost: "One run" } : {}),
  ...(kind === "gap" ? {} : { observedBy: "A run by hand" }),
});
const requestOf = ({ kind }: Consent, at: number) => {
  const base = { id: `ask-${at}`, head: HEAD, scenario: `step-${at}` };
  if (kind === "check") return { ...base, kind };
  if (kind === "gap")
    return {
      ...base,
      kind,
      planned: true,
      missingCapability: "A second host",
      reason: "No run reaches it.",
      alternatives: [{ attempted: "One host", result: "It proves half." }],
      remedies: ["Accept the gap, or keep the change held."],
    };
  return {
    ...base,
    kind: "effect" as const,
    action: `Step ${at} of the work`,
    destination: "The person's own host",
    audience: "Everyone on it",
    visibility: "others" as const,
    persistent: true,
    purpose: "Finish the work.",
    lastingEffects: "What it writes stays.",
    cleanup: "None",
    access: "The person's own access",
    preChange: true,
    prerequisitePublication: false,
  };
};

/** A started task whose plan holds a scenario for each consent, with its crewmate's own doors. */
async function planned(consents: readonly Consent[]) {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  seedProject(h.db, {
    id: "steps",
    name: "steps",
    path: scratchDir("infinitary-steps-"),
    origin: "https://github.com/octo/steps.git",
    delivery: "direct-pr",
  });
  const { taskId } = await h.supervisor.intake.commission({
    title: "Run the steps",
    intent: intentOf("run the steps"),
    repoId: "steps",
  });
  await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1), { interval: 1 });
  vi.mocked(h.workspace.branchHead).mockResolvedValue(HEAD);
  vi.mocked(h.workspace.reviewChangedFiles).mockResolvedValue([]);
  const spec = h.specs[0];
  if (!spec?.onCard || !spec.onCloseCard || !spec.onReport)
    throw new Error("the crewmate has no doors");
  const { onCard, onCloseCard, onReport } = spec;
  let scenarios = consents.map(scenarioOf);
  const plan = () =>
    onReport("The plan.", undefined, {
      validation: {
        kind: "plan",
        previousRevision: h.tasks.get(taskId)?.delivery?.liveValidation?.scenarioRevision ?? 0,
        reason: "The steps need answers.",
        scenarios,
      },
    });
  await plan();
  const replan = (next: (now: ValidationScenario[]) => ValidationScenario[]) => {
    scenarios = next(scenarios);
    return plan();
  };
  return { h, crewmate, taskId, spec: { ...spec, onCard, onCloseCard, onReport }, plan, replan };
}
type Planned = Awaited<ReturnType<typeof planned>>;

/** The card's own crewmate puts it off on the captain's words in its thread. */
async function putOffInWords({ h, taskId }: Planned, id: string) {
  h.supervisor.cardActions.replyToCard(id, "Ask me again when I say so.");
  await tick();
  const answersMessage = askedOn(h.supervisor, id);
  const told = h.supervisor.cards.threads.replyFromCrewmate(taskId, {
    cardId: id,
    text: "I put it off until you ask.",
    ...(answersMessage === undefined ? {} : { answersMessage }),
    putsOff: { kind: "word" },
  });
  expect(told).toContain("puts the card off");
}

/** The first mate's line as the crewmate is served it: a choice that left its turn running reads it in the middle. */
async function lineServed({ h, crewmate, taskId }: Planned): Promise<string> {
  await h.supervisor.steer.steerCrewmate(taskId, LINE);
  await tick();
  const served = [
    ...crewmate.promptCalls,
    ...crewmate.steer.mock.calls.map(([text]) => String(text)),
  ];
  return served.findLast((text) => text.includes(LINE)) ?? "";
}

async function played(consents: readonly Consent[]) {
  const task = await planned(consents);
  const { h, crewmate, taskId, spec, plan, replan } = task;
  const ids: (string | undefined)[] = [];
  for (const [at, consent] of consents.entries()) {
    vi.setSystemTime(Date.now() + 60_000);
    if (at > 0) await h.supervisor.steer.steerCrewmate(taskId, "Ask the next one.");
    const { kind, end } = consent;
    if (kind !== "marked")
      await spec.onReport("The ask.", undefined, {
        validation: { kind: "request", request: requestOf(consent, at) },
      });
    if (end === "unasked") {
      ids.push(undefined);
      await endTurn(crewmate, taskId, "The step waits.");
      continue;
    }
    const ask = {
      id: `step-${at}`,
      title: `Take step ${at}?`,
      body: "<p>Nothing runs before you answer.</p>",
      actions: [
        { id: "yes", label: "Take it", default: true },
        { id: "no", label: "Not now" },
        { id: "later", label: "Not until I ask", until: { kind: "word" as const } },
      ],
      ...(kind === "marked"
        ? { allows: { action: "yes", covers: `Step ${at} of the work` } }
        : { validationDecision: { request: `ask-${at}`, action: "yes" } }),
    };
    await spec.onCard(ask);
    if (end === "note")
      await spec.onCard({ id: ask.id, title: "Noted", body: "<p>Noted.</p>", actions: [] });
    await endTurn(crewmate, taskId, "The step waits on your answer.");
    vi.setSystemTime(Date.now() + 60_000);
    const id = `card-${taskId}-${ask.id}`;
    ids.push(id);
    const up = h.supervisor.cards.get(id);
    if (!up) throw new Error(`the ask did not go up: ${JSON.stringify(consent)}`);
    if (end === "script") h.supervisor.cardActions.act(id, "yes", "frame");
    else if (end === "aside") h.supervisor.cards.dismiss(up);
    else if (end === "crewmate's close")
      await spec.onCloseCard({ cardId: id, reason: "Not needed." });
    else if (end === "app's close") h.supervisor.cards.retireTaskCards(taskId, "the work changed");
    else if (end.startsWith("back in words")) {
      await putOffInWords(task, id);
    } else if (end === "taken back" || end.startsWith("yes"))
      h.supervisor.cardActions.act(id, "yes", "chrome");
    else if (end.startsWith("back") || end.startsWith("later"))
      h.supervisor.cardActions.act(id, "later", "chrome");
    else if (end === "no") h.supervisor.cardActions.act(id, "no", "chrome");
    await tick();
    if (end.startsWith("back")) {
      expect(h.supervisor.cards.get(id)).toBeUndefined();
      expect(h.supervisor.cards.putOffs.raiseCard(id)).toBe(true);
      if (end.endsWith("then yes")) h.supervisor.cardActions.act(id, "yes", "chrome");
      if (end.endsWith("then no")) h.supervisor.cardActions.act(id, "no", "chrome");
      if (end.endsWith("then note"))
        await spec.onCard({ id: ask.id, title: "Noted", body: "<p>Noted.</p>", actions: [] });
      await tick();
    }
    if (end === "yes, then moved") {
      vi.mocked(h.workspace.branchHead).mockResolvedValue(NEXT_HEAD);
      await plan();
    }
    if (end === "yes, then reworded") {
      await replan((now) =>
        now.map((one) =>
          one.id === `step-${at}` ? { ...one, expected: "The step ends twice." } : one,
        ),
      );
    }
    if (end === "later, then dropped") {
      await replan((now) => now.filter((one) => one.id !== `step-${at}`));
    }
    if (end === "later, then answered") {
      await spec.onReport("The ask again.", undefined, {
        validation: {
          kind: "request",
          request: { ...requestOf(consent, at), id: `again-${at}` },
        },
      });
      await spec.onCard({
        ...ask,
        id: `again-${at}`,
        validationDecision: { request: `again-${at}`, action: "yes" },
      });
      await endTurn(crewmate, taskId, "The step waits on your answer.");
      h.supervisor.cardActions.act(`card-${taskId}-again-${at}`, "yes", "chrome");
      await tick();
      const again = h.tasks
        .get(taskId)
        ?.delivery?.liveValidation?.permissions.find((one) => one.request.id === `again-${at}`);
      expect(again?.state).toBe("approved");
    }
    if (end === "taken back") h.supervisor.overrides.withdrawAllowance(taskId, id);
    if (!["open", "aside", "note", "script", "crewmate's close", "app's close"].includes(end))
      await endTurn(crewmate, taskId, "I read the answer.");
  }
  const key = h.tasks.get(taskId)?.key ?? taskId;
  const row = (await spec.onQueryTasks?.({ key }))?.rows[0];
  const reads = await Promise.all(
    ids.map(async (id) =>
      id === undefined ? undefined : (JSON.parse((await spec.onReadCard?.(id)) ?? "") as CardRead),
    ),
  );
  return { row, reads, ids, line: await lineServed(task) };
}

async function holds(consents: readonly Consent[]) {
  const told = JSON.stringify(consents);
  const { row, reads, ids, line } = await played(consents);
  const rule = ended(consents);
  const named = line.split("\n").filter((text) => text.startsWith("- "));
  for (const [at, consent] of rule.entries()) {
    const [state, by] = ENDS[consent.end];
    const standing = row?.consents?.find((one) =>
      ids[at] ? one.card === ids[at] : one.request === `ask-${at}`,
    );
    expect([told, at, standing?.state, standing?.by]).toEqual([told, at, state, by]);
    if (state === "declined") expect(standing?.words).toContain('they chose "Not now" and not');
    const card = reads[at];
    if (card) expect([told, card.consent]).toEqual([told, standing]);
    for (const words of [standing?.words, ...(card ? [card.body] : [])]) {
      const saysYes = words?.includes("the app keeps that yes") === true;
      const saysNothing = words?.includes("allows nothing") === true;
      expect([told, at, saysYes, saysNothing]).toEqual([
        told,
        at,
        state === "yes",
        state !== "yes",
      ]);
    }
    const lines = named.filter((text) => text.includes(`Step ${at} of the work`));
    expect([told, at, lines.length]).toEqual([told, at, waits(consent) ? 1 : 0]);
  }
  const open = rule.filter(waits).length;
  expect([told, line.includes(LINE)]).toEqual([told, true]);
  expect([told, named.length]).toEqual([told, open]);
  expect([told, line.includes("On the record:")]).toEqual([told, open > 0]);
}

describe("each consent a task asks for, over every way it can stand", () => {
  it("covers each kind's ends and every pair of two effects' ends", () => {
    expect([EACH.length, PAIRS.flat().length]).toEqual([65, 256]);
  });

  it.each(EACH.map((consents) => [consents[0]?.kind, consents[0]?.end, consents] as const))(
    "reads a %s consent's %s as the record holds it",
    async (_kind, _end, consents) => holds(consents),
  );

  it.each(PAIRS.map((pairs) => [pairs[0]?.[0]?.end, pairs] as const))(
    "names exactly the unanswered ones of two, the first %s",
    async (_end, pairs) => {
      for (const consents of pairs) await holds(consents);
    },
  );
});

/**
 * Bound: a card asking two checks or two gaps, revised to leave the first
 * out, then closed by each choice the captain can make of the second. Their
 * choice answers only what that version asked.
 */
describe("a request a revised card left out, over what the captain then does with the card", () => {
  const CLOSES = ["yes", "no", "later", "later in words"] as const;
  it.each((["check", "gap"] as const).flatMap((kind) => CLOSES.map((close) => ({ kind, close }))))(
    "still waits, a $kind on a card closed by $close",
    async ({ kind, close }) => {
      const consents = [0, 1].map((): Consent => ({ kind, end: "open" }));
      const task = await planned(consents);
      const { h, crewmate, taskId, spec } = task;
      for (const [at, consent] of consents.entries())
        await spec.onReport("The ask.", undefined, {
          validation: { kind: "request", request: requestOf(consent, at) },
        });
      const ask = {
        id: "steps",
        title: "Take these steps?",
        body: "<p>Nothing runs before you answer.</p>",
        actions: [
          { id: "yes", label: "Take it", default: true },
          { id: "no", label: "Not now" },
          { id: "later", label: "Not until I ask", until: { kind: "word" as const } },
        ],
      };
      const list = { request: "ask-0", action: "yes", [`${kind}s`]: ["ask-1"] };
      await spec.onCard({ ...ask, validationDecision: list });
      await endTurn(crewmate, taskId, "The steps wait on your answer.");
      await h.supervisor.steer.steerCrewmate(taskId, "Ask about the second only.");
      await spec.onCard({ ...ask, validationDecision: { request: "ask-1", action: "yes" } });
      await endTurn(crewmate, taskId, "The second step waits on your answer.");
      const id = `card-${taskId}-steps`;
      if (close === "later in words") await putOffInWords(task, id);
      else h.supervisor.cardActions.act(id, close, "chrome");
      await tick();
      expect(h.supervisor.cards.get(id)).toBeUndefined();
      const named = (await lineServed(task)).split("\n").filter((text) => text.startsWith("- "));
      const leftOut = named.filter((text) => text.includes("Step 0 of the work"));
      expect(leftOut).toEqual([
        expect.stringContaining(`request ask-0, card ${id} no longer asks it`),
      ]);
      const kept = named.filter((text) => text.includes("Step 1 of the work"));
      expect(kept).toEqual(
        close.startsWith("later") ? [expect.stringContaining("which they put off")] : [],
      );
    },
  );
});

/**
 * Bound: an effect of each kind the start gate tells apart - one tied to its
 * version, a validation write and a prerequisite publication - at the version
 * it was asked at and a later one, with its scenario as asked, reworded and
 * dropped.
 */
describe("a yes to an effect, over what can change after it", () => {
  const consent: Consent = { kind: "effect", end: "yes" };
  const asked = scenarioOf(consent, 0);
  const KINDS = {
    "tied to its version": {},
    "a validation write": {
      preChange: false,
      forgeWrite: { host: "github.com", method: "POST" as const, path: "/repos/octo/steps/issues" },
    },
    "a prerequisite publication": {
      preChange: false,
      prerequisitePublication: true,
      publication: { repoId: "steps", branch: "steps" },
    },
  };
  const PLANS = {
    "as asked": [asked],
    reworded: [{ ...asked, expected: "The step ends twice." }],
    dropped: [],
  };
  const acts = (kind: string, head: string, plan: string) =>
    head === HEAD || kind === "a validation write"
      ? plan === "as asked"
      : kind === "a prerequisite publication";

  it.each(
    Object.entries(KINDS).flatMap(([kind, fields]) =>
      [HEAD, NEXT_HEAD].flatMap((head) =>
        Object.entries(PLANS).map(([plan, scenarios]) => ({ kind, fields, head, plan, scenarios })),
      ),
    ),
  )("$kind at $head, its scenario $plan", ({ kind, fields, head, plan, scenarios }) => {
    const permission = {
      request: { ...requestOf(consent, 0), ...fields },
      scenario: asked,
      state: "approved",
      at: 1,
    } as ValidationPermission;
    const state = { scenarios, permissions: [permission] } as unknown as LiveValidation;
    expect(approvalStillActs(state, permission, head)).toBe(acts(kind, head, plan));
  });
});

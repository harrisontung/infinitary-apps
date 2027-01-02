import type { Core } from "@core/index";
import { forgeScope } from "@core/integrations/scopes";
import { costCardId } from "@core/orchestrator/costLimits";
import { CostLimitStore } from "@core/storage/costLimitStore";
import { openDatabase } from "@core/storage/db";
import { UsageStore } from "@core/storage/usageStore";
import { seedTask } from "@core/tasks/seedTask";
import type { AllowKind } from "@shared/allowMenu";
import { savedScope } from "@shared/placeFacts";
import type { IntegrationAsk } from "@shared/writeAsk";
import { clearPhoneCards } from "./phoneCrewCards";

const LABELS = { id: "phone-label-issues", ask: "phone-label-issues-ask" };
const LEDGER = { id: "phone-harbour-ledger", limitUsd: 5, spentUsd: 5.25 };
const LABELS_CARD = `integration-ask-${LABELS.ask}`;

/** The home's record on a connection of its own, since the core keeps these two stores to itself. */
function withRecord<T>(core: Core, use: (db: ReturnType<typeof openDatabase>) => T): T {
  const db = openDatabase(core.paths.userData);
  try {
    return use(db);
  } finally {
    db.close();
  }
}

/** What a held change on GitHub offers: only this time, the rest of its task, and always in this repository. */
function raiseIntegrationAsk(core: Core): string {
  const write = {
    method: "POST",
    path: "/repos/octo/harbour-charts/issues/14/labels",
    body: JSON.stringify({ labels: ["stale"] }),
  };
  const ask: IntegrationAsk = {
    id: LABELS.ask,
    kind: "integration",
    integration: "github",
    connection: "c-github",
    place: "GitHub",
    action: "write",
    label: "Change something on GitHub",
    description:
      "POST, PATCH, PUT or DELETE one path through the captain's GitHub sign-in; body is JSON text.",
    effect: "changes",
    reason: "Issue 14 has had no reply for ninety days.",
    input: JSON.stringify(write),
    scope: savedScope(forgeScope("github")(write)),
    always: "place",
    why: { reason: "once" },
    at: Date.now(),
  };
  const { tasks, supervisor } = core.services;
  seedTask(tasks, { id: LABELS.id, title: "Label the harbour's old issues", status: "idle" });
  tasks.delivery.keepWriteAsk(LABELS.id, ask);
  supervisor.integrationAsks.askIntegration(LABELS.id, ask);
  return LABELS_CARD;
}

/** A task past its limit, by a response recorded in the ledger that the limit reads. */
function passCostLimit(core: Core): string {
  const { tasks, supervisor } = core.services;
  seedTask(tasks, { id: LEDGER.id, title: "Balance the harbour ledger", status: "idle" });
  supervisor.costLimits.setTaskLimit(LEDGER.id, { usd: LEDGER.limitUsd });
  withRecord(core, (db) =>
    new UsageStore(db).record({
      taskId: LEDGER.id,
      model: { provider: "openai-codex", id: "gpt-6.2-sol" },
      usage: {
        input: 120_000,
        output: 30_000,
        cacheRead: 990_000,
        cacheWrite: 60_000,
        cost: LEDGER.spentUsd,
        costSource: "listed-prices",
      },
      at: Date.now(),
    }),
  );
  supervisor.costLimits.recorded(LEDGER.id);
  return costCardId(LEDGER.id);
}

/**
 * The Allow menu's cards for the `cards-swipe` part: a held change on GitHub and a task past its cost limit, each raised
 * through the computer's own path. Answers each card's title.
 */
export async function raiseAllowCards(core: Core): Promise<Record<string, string>> {
  await clearPhoneCards(core);
  const ids = { integration: raiseIntegrationAsk(core), cost: passCostLimit(core) };
  const { cards } = core.services.supervisor;
  cards.flushBroadcast();
  return Object.fromEntries(
    Object.entries(ids).map(([name, id]) => {
      const card = cards.get(id);
      if (!card) throw new Error(`The ${name} card did not go up`);
      return [name, card.title];
    }),
  );
}

/** Which yes the computer took on each card, and the ledger task's own limit after it. */
export function allowCardsAnswered(core: Core): Record<string, unknown> {
  const { cards } = core.services.supervisor;
  const answered = (id: string) => {
    const ending = cards.past(id)?.ending;
    return ending && "actionId" in ending ? (ending.actionId ?? null) : null;
  };
  return {
    integration: answered(LABELS_CARD),
    cost: answered(costCardId(LEDGER.id)),
    limit: withRecord(core, (db) => new CostLimitStore(db).taskLimit(LEDGER.id)?.limit ?? null),
  };
}

/** The yes each card's draft on the computer holds, which every screen reads; null while it stands on its start. */
export function allowCardsPicked(core: Core): Record<string, AllowKind | null> {
  const picked = (id: string) =>
    core.services.cardDrafts.read().find((one) => one.cardId === id)?.allow ?? null;
  return { integration: picked(LABELS_CARD), cost: picked(costCardId(LEDGER.id)) };
}

/** Another screen picks a yes on the cost card's menu, or its start with null, as a window on a Mac would. */
export async function pickCostElsewhere(core: Core, allow: AllowKind | null) {
  const cardId = costCardId(LEDGER.id);
  const card = core.services.supervisor.cards.get(cardId);
  const now = core.services.cardDrafts.read().find((one) => one.cardId === cardId);
  return await core.dispatch("inf:cards:draft", [
    cardId,
    {
      since: now?.revision ?? 0,
      ...(card?.lifecycleId ? { lifecycle: card.lifecycleId } : {}),
      allow,
    },
  ]);
}

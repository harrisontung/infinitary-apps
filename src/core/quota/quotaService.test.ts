import type { QuotaSnapshotView } from "@shared/quota";
import { describe, expect, it, test, vi } from "vitest";
import { openInMemoryDatabase } from "../storage/db";
import { buildModelsCatalog } from "./catalog";
import type { QuotaFetchResult } from "./fetchQuota";
import { claudeAccessOutcome } from "./outcome";
import { mergeStaleProviders, QuotaService } from "./quotaService";

const SNAPSHOT: QuotaSnapshotView = {
  generatedAt: "2026-08-13T20:00:00Z",
  fetchedAt: 1000,
  providers: [
    {
      provider: "claude",
      label: "Claude",
      plan: "Max 20x",
      account: "kun@example.com",
      status: "ok",
      stale: false,
      windows: [
        {
          id: "session",
          label: "session",
          percentRemaining: 74,
          resetText: "resets 3pm",
          pace: "ahead",
        },
        { id: "weekly", label: "weekly", percentRemaining: 62, pace: "on_pace" },
      ],
    },
    {
      provider: "grok",
      label: "Grok",
      status: "auth_required",
      stale: true,
      windows: [],
    },
  ],
};

const CATALOG = {
  generatedAt: "2026-08-13T20:00:00Z",
  models: [
    {
      provider: "claude",
      id: "claude-opus-4-5",
      label: "opus 4.5",
      effectivePercentRemaining: 62,
      paceStatus: "unknown" as const,
    },
    {
      provider: "codex",
      id: "gpt-5.5",
      label: "gpt-5.5",
    },
  ],
};

describe("QuotaService", () => {
  it("persists snapshots, restores the latest on boot, and single-flights refreshes", async () => {
    const db = openInMemoryDatabase();
    const broadcast = vi.fn();
    const refresh = vi.fn(async () => ({ snapshot: SNAPSHOT, catalog: CATALOG }));
    const service = new QuotaService({ refresh, db, broadcast, now: () => 5000 });
    const [a, b] = await Promise.all([service.refresh("demand"), service.refresh("demand")]);
    expect(a).toBe(b);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(service.latest()?.providers).toHaveLength(2);
    expect(service.latestModels()?.models).toHaveLength(2);

    const restored = new QuotaService({ refresh, db, broadcast });
    expect(restored.latest()?.generatedAt).toBe("2026-08-13T20:00:00Z");
  });

  it("reads the saved snapshot at start with the switches as they stand now", async () => {
    // docs/quota.md "Keep going on credits": a switch turned off before a
    // restart spends no credits on the saved snapshot's old mark.
    const db = openInMemoryDatabase();
    const broadcast = vi.fn();
    const on = (snapshot: QuotaSnapshotView): QuotaSnapshotView => ({
      ...snapshot,
      providers: snapshot.providers.map((row) => ({ ...row, keepGoingOnCredits: true })),
    });
    const off = (snapshot: QuotaSnapshotView): QuotaSnapshotView => ({
      ...snapshot,
      providers: snapshot.providers.map(({ keepGoingOnCredits: _was, ...row }) => row),
    });
    const refresh = vi.fn(async () => ({ snapshot: SNAPSHOT, catalog: CATALOG }));
    const before = new QuotaService({ refresh, db, broadcast, stamp: on });
    await before.refresh("demand");
    expect(before.latest()?.providers[0]?.keepGoingOnCredits).toBe(true);

    const restarted = new QuotaService({ refresh, db, broadcast, stamp: off });
    expect(restarted.latest()?.providers[0]?.keepGoingOnCredits).toBeUndefined();
  });

  it("rebuilds the model catalog over the last snapshot without fetching, and re-pushes it", async () => {
    // docs/model-lists.md: a runtime catalog read landed a model the catalog
    // had no row for, so routing could neither name nor pick it.
    const db = openInMemoryDatabase();
    const broadcast = vi.fn();
    const refresh = vi.fn(async () => ({ snapshot: SNAPSHOT, catalog: CATALOG }));
    let served = CATALOG.models;
    const service = new QuotaService({
      refresh,
      db,
      broadcast,
      catalogFor: (snapshot) => ({ generatedAt: snapshot.generatedAt, models: served }),
    });
    service.recatalog();
    expect(broadcast).not.toHaveBeenCalled();
    await service.refresh("startup");
    served = [...CATALOG.models, { provider: "xai", id: "grok-4.8", label: "Grok 4.8" }];
    service.recatalog();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(service.latestModels()?.models.map((model) => model.id)).toContain("grok-4.8");
    expect(broadcast).toHaveBeenCalledTimes(2);
  });

  it("keeps the last snapshot when the refresh throws", async () => {
    const db = openInMemoryDatabase();
    let fail = false;
    const refresh = vi.fn(async () => {
      if (fail) throw new Error("network down");
      return { snapshot: SNAPSHOT, catalog: CATALOG };
    });
    const service = new QuotaService({ refresh, db, broadcast: () => {} });
    await service.refresh("demand");
    fail = true;
    const snapshot = await service.refresh("demand");
    expect(snapshot?.providers).toHaveLength(2);
  });

  it("a demand refresh chains after an in-flight background tick instead of being swallowed", async () => {
    const db = openInMemoryDatabase();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reasons: string[] = [];
    const refresh = vi.fn(async (reason?: string) => {
      reasons.push(reason ?? "");
      if (reasons.length === 1) await gate;
      return { snapshot: SNAPSHOT, catalog: CATALOG };
    });
    const service = new QuotaService({ refresh, db, broadcast: () => {}, now: () => 5000 });
    const background = service.refresh("interval");
    const demand = service.refresh("demand");
    release();
    const [fromBackground, fromDemand] = await Promise.all([background, demand]);
    expect(refresh.mock.calls.map((call) => call[0])).toEqual(["interval", "demand"]);
    expect(fromBackground).toBeDefined();
    expect(fromDemand).toBeDefined();
  });
  // INF-1079: after a switch of the machine's Claude login, the old login's
  // spent reading must not stand in for the new one's.
  it("takes a changed login's reading after one in flight, and never carries the old login's forward", async () => {
    const db = openInMemoryDatabase();
    const row = (status: "ok" | "unavailable", percent?: number) => ({
      provider: "claude",
      label: "Claude",
      accountId: "c1",
      status,
      stale: false,
      windows:
        percent === undefined
          ? []
          : [{ id: "five_hour", label: "session", percentRemaining: percent }],
    });
    const answers = [row("ok", 0), row("unavailable"), row("unavailable"), row("ok", 80)];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reasons: string[] = [];
    const refresh = vi.fn(async (reason?: string) => {
      reasons.push(reason ?? "");
      if (reasons.length === 2) await gate;
      const provider = answers[reasons.length - 1] ?? row("unavailable");
      return {
        snapshot: { generatedAt: "t", fetchedAt: 5000, providers: [provider] },
        catalog: CATALOG,
      };
    });
    const service = new QuotaService({ refresh, db, broadcast: () => {}, now: () => 5000 });
    await service.refresh("startup");

    // A read that could not be taken keeps the last reading - the same login's.
    const kept = service.refresh("interval");
    service.forgetAccount("c1");
    const changed = service.refresh("account-changed");
    release();
    await kept;
    // The login changed: the old login's 0% is not this account's any more.
    expect(service.latest()?.providers[0]).toMatchObject({ status: "unavailable", windows: [] });
    await changed;
    expect(reasons).toEqual(["startup", "interval", "account-changed"]);
    expect(await service.refresh("demand")).toMatchObject({
      providers: [{ status: "ok", windows: [{ percentRemaining: 80 }] }],
    });
  });
});

describe("mergeStaleProviders", () => {
  it("does not revive auth_required from a previous ok card", () => {
    const next: QuotaSnapshotView = {
      generatedAt: "later",
      fetchedAt: 2000,
      providers: [
        { provider: "claude", label: "Claude", status: "auth_required", stale: false, windows: [] },
      ],
    };
    expect(mergeStaleProviders(next, SNAPSHOT).providers[0]?.status).toBe("auth_required");
  });

  const emptyRow = (status: QuotaSnapshotView["providers"][number]["status"], reason?: string) => ({
    generatedAt: "later",
    fetchedAt: 2000,
    providers: [
      {
        provider: "claude",
        label: "Claude",
        status,
        stale: false,
        windows: [],
        ...(reason ? { reason } : {}),
      },
    ],
  });

  it.each(["unavailable", "rate_limited", "not_measured"] as const)(
    "keeps a real reading through a %s pass instead of wiping the card",
    (status) => {
      const merged = mergeStaleProviders(emptyRow(status, "timeout"), SNAPSHOT, 3000);
      expect(merged.providers[0]).toMatchObject({
        status: "ok",
        stale: true,
        reason: "timeout",
        // The row states when the windows it is showing were measured, rather
        // than borrowing the new snapshot's fetch time.
        measuredAt: 1000,
      });
      expect(merged.providers[0]?.windows).toHaveLength(2);
    },
  );

  // The captain's answer on INF-3449: an account that switches to access set
  // up for Claude Code on update has its allowance no longer measured, so the
  // subscription's last reading is not carried onto it.
  it("carries no subscription reading onto a Claude account now on access set up for Claude Code", () => {
    const outcome = claudeAccessOutcome("claude-settings");
    const next: QuotaSnapshotView = {
      generatedAt: "later",
      fetchedAt: 2000,
      providers: [{ provider: "claude", label: "Claude", stale: false, ...outcome }],
    };
    const merged = mergeStaleProviders(next, SNAPSHOT, 3000);
    expect(merged.providers[0]).toMatchObject({
      status: "not_measured",
      windows: [],
      detail: outcome.detail,
    });
  });

  it("drops a carried-forward window whose own reset has already passed", () => {
    const previous: QuotaSnapshotView = {
      generatedAt: "earlier",
      fetchedAt: 1000,
      providers: [
        {
          provider: "claude",
          label: "Claude",
          status: "ok",
          stale: false,
          measuredAt: 1000,
          windows: [
            { id: "session", label: "session", percentRemaining: 20, resetsAtMs: 2500 },
            { id: "weekly", label: "weekly", percentRemaining: 62, resetsAtMs: 9000 },
          ],
        },
      ],
    };
    const merged = mergeStaleProviders(emptyRow("unavailable"), previous, 3000);
    expect(merged.providers[0]?.windows.map((window) => window.id)).toEqual(["weekly"]);
  });

  it("never borrows a sibling account's windows", () => {
    const previous: QuotaSnapshotView = {
      generatedAt: "earlier",
      fetchedAt: 1000,
      providers: [
        {
          provider: "claude",
          label: "Claude",
          accountId: "acct_a",
          status: "ok",
          stale: false,
          windows: [{ id: "session", label: "session", percentRemaining: 40 }],
        },
      ],
    };
    const next: QuotaSnapshotView = {
      generatedAt: "later",
      fetchedAt: 2000,
      providers: [
        {
          provider: "claude",
          label: "Claude",
          accountId: "acct_b",
          status: "unavailable",
          stale: false,
          windows: [],
        },
      ],
    };
    expect(mergeStaleProviders(next, previous, 3000).providers[0]?.windows).toEqual([]);
  });
});

/**
 * Intent: issue 855 - Antigravity's allowance reads on the schedule every
 * other provider reads on (start, every five minutes, focus, wake), and on
 * no other refresh: a press, a pushed reading or a changed login are not it.
 */
describe("QuotaService scheduled listeners", () => {
  test("tell a listener of each scheduled reason and of no other", async () => {
    const refresh = vi.fn(async () => ({ snapshot: SNAPSHOT, catalog: CATALOG }));
    const service = new QuotaService({
      refresh,
      db: openInMemoryDatabase(),
      broadcast: vi.fn(),
      now: () => 5000,
    });
    const heard = vi.fn();
    service.scheduledListeners.push(heard);

    for (const reason of ["startup", "interval", "focus", "resume"]) await service.refresh(reason);
    expect(heard).toHaveBeenCalledTimes(4);

    for (const reason of ["demand", "pushed", "account-changed"]) await service.refresh(reason);
    expect(heard).toHaveBeenCalledTimes(4);
  });
});

/**
 * Intent: the maintainers' review of #1898 - a reading taken outside the
 * sensor is shown with its catalog, asking no provider, and a sensor read in
 * flight does not put the older row back.
 */
describe("QuotaService rows laid over a reading", () => {
  const row = (percentRemaining: number) => ({
    provider: "antigravity",
    label: "Antigravity",
    accountId: "acct_agy",
    status: "ok" as const,
    stale: false,
    windows: [{ id: "model:gemini:7d", label: "weekly (Gemini)", percentRemaining }],
  });

  test("keeps the laid row over the sensor read that was in flight", async () => {
    let answer = () => {};
    const refresh = vi.fn(
      () =>
        new Promise<QuotaFetchResult>((resolve) => {
          answer = () =>
            resolve({ snapshot: { ...SNAPSHOT, providers: [row(10)] }, catalog: CATALOG });
        }),
    );
    const service = new QuotaService({
      refresh,
      catalogFor: (snapshot) =>
        buildModelsCatalog(
          [
            {
              provider: "google-antigravity",
              id: "gemini-3-pro",
              name: "Gemini 3 Pro",
            },
          ],
          snapshot.providers,
          snapshot.generatedAt,
        ),
      db: openInMemoryDatabase(),
      broadcast: vi.fn(),
    });
    void service.refresh("interval");
    const laid = service.lay(() => [row(75)]);
    answer();
    await laid;

    expect(service.latest()?.providers).toEqual([row(75)]);
    expect(service.latestModels()?.models).toMatchObject([
      { id: "gemini-3-pro", effectivePercentRemaining: 75 },
    ]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

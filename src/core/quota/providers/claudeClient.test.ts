import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { asAView } from "../../askedFromAView";
import { acquireSessionLease } from "../../claude/claudeStoreLease";
import { askClaudeUsage, CLAUDE_USAGE_READ } from "../../claude/claudeUsageRead";
import { createQuotaFetcher } from "../fetchQuota";
import { readClientAllowance, usesClientMeter } from "./claudeClient";

// docs/quota.md: the installed client's idle read serves the remote meter without competing with a session.
it("reads the account’s client windows only while the store is free", async () => {
  const record = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../tests/fixtures/quota-credits/claude-usage.json"),
      "utf8",
    ),
  );
  const model = record.limits.find((row: { kind: string }) => row.kind === "weekly_scoped");
  const dir = scratchDir("client-allowance-");
  const reads: (string | undefined)[] = [];
  const fetch = createQuotaFetcher({
    now: () => Date.parse("2026-11-16T12:00:00Z"),
    auth: {
      accounts: () => [
        {
          accountId: "claude",
          accountLabel: "Work",
          quotaId: "claude",
          piId: "anthropic-claude",
          providerLabel: "Claude",
        },
      ],
      resolve: async () => ({
        usingOAuth: true,
        clientUsage: (now) =>
          readClientAllowance(dir, now, (options) =>
            askClaudeUsage({
              ...options,
              cwd: dir,
              env: { HOME: dir },
              factory: ({ options }) => ({
                [CLAUDE_USAGE_READ]: async () => {
                  reads.push(options.env?.CLAUDE_CONFIG_DIR);
                  return {
                    session: {
                      total_cost_usd: 0,
                      total_api_duration_ms: 0,
                      total_duration_ms: 0,
                      total_lines_added: 0,
                      total_lines_removed: 0,
                      model_usage: {},
                    },
                    subscription_type: "max",
                    rate_limits_available: true,
                    behaviors: null,
                    rate_limits: {
                      seven_day: record.seven_day,
                      model_scoped: [
                        {
                          display_name: model.scope.model.display_name,
                          utilization: model.percent,
                          resets_at: model.resets_at,
                        },
                      ],
                    },
                  };
                },
                close: () => {},
              }),
            }),
          ),
      }),
    },
    http: async () => {
      throw new Error("The client owns this request");
    },
    models: () => [],
  });
  const read = async () => (await fetch("demand")).snapshot.providers[0];
  const release = await acquireSessionLease(dir);
  try {
    expect(await read()).toMatchObject({ status: "unavailable", windows: [] });
  } finally {
    release();
  }
  expect(await read()).toMatchObject({
    status: "ok",
    plan: "max",
    windows: [
      { id: "model:fable", percentRemaining: 34 },
      { id: "seven_day", percentRemaining: 39 },
    ],
  });
  expect(reads).toEqual([dir]);
});

// docs/quota.md: only the attended Mac's own window may ask macOS about the allowance.
it("routes every remote or unattended Mac read to the client", () => {
  for (const platform of ["darwin", "linux", "win32"] as const)
    for (const present of [true, false, undefined]) {
      const read = () =>
        usesClientMeter(present === undefined ? undefined : () => present, platform);
      expect(read()).toBe(platform === "darwin" && present !== true);
      expect(asAView(read, { view: "studio" })).toBe(platform === "darwin");
    }
});

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ANTIGRAVITY_PROVIDER_ID } from "@shared/antigravity";
import type { QuotaSnapshotView } from "@shared/quota";
import { expect, test, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { startComputerAccounts } from "./accounts";

// Intent: the maintainers' review of #1898 - on a computer that runs work the
// schedule's Antigravity read is told to the home without asking any other
// provider again.
test("tells the home the schedule's reading without asking the other providers again", async () => {
  const dataDir = scratchDir("infinitary-helper-idle-read-");
  mkdirSync(join(dataDir, "accounts"), { recursive: true });
  const antigravity = {
    id: "acct_agy",
    providerId: ANTIGRAVITY_PROVIDER_ID,
    kind: "subscription_oauth",
    label: "Personal",
    enabled: true,
    createdAt: 3,
  };
  const kimi = {
    id: "acct_kimi",
    providerId: "kimi-coding",
    kind: "api_key",
    label: "Kimi",
    enabled: true,
    createdAt: 4,
  };
  writeFileSync(
    join(dataDir, "accounts", "registry.json"),
    JSON.stringify({
      version: 1,
      accounts: [antigravity, kimi],
      pins: { [ANTIGRAVITY_PROVIDER_ID]: antigravity.id },
    }),
  );
  mkdirSync(join(dataDir, "accounts", kimi.providerId, kimi.id), { recursive: true });
  writeFileSync(
    join(dataDir, "accounts", kimi.providerId, kimi.id, "auth.json"),
    JSON.stringify({ "kimi-coding": { type: "api_key", key: "sk-kimi-standin-0042" } }),
  );
  const asked: string[] = [];
  let showGemini = () => {};
  const firstReadTold = new Promise<void>((resolve) => {
    showGemini = resolve;
  });
  const told: QuotaSnapshotView[] = [];
  const accounts = await startComputerAccounts({
    dataDir,
    clock: false,
    http: async (url) => {
      asked.push(url);
      return { status: 500 };
    },
    onAllowance: (snapshot) => {
      told.push(snapshot);
      showGemini();
    },
    antigravity: {
      program: () => undefined,
      // Answers after the sensor's own read, so the two cannot share one.
      readUsage: async () => {
        await firstReadTold;
        return {
          status: "ok",
          windows: [{ windowId: "model:gemini:7d", utilization: 0.25, at: 1_800_000_000_000 }],
        };
      },
    },
  });
  try {
    await vi.waitFor(() =>
      expect(
        told.at(-1)?.providers.find((row) => row.accountId === antigravity.id)?.windows,
      ).toMatchObject([{ percentRemaining: 75 }]),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(asked).toEqual([expect.stringContaining("kimi")]);
  } finally {
    accounts.close();
  }
});

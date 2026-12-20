import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { asAView } from "../../askedFromAView";
import { acquireSessionLease } from "../../claude/claudeStoreLease";
import { readClientAllowance, usesClientMeter } from "./claudeClient";

// docs/quota.md: the installed client's idle read serves the remote meter without competing with a session.
it("reads the account’s client windows only while the store is free", async () => {
  const limits: NonNullable<
    Awaited<ReturnType<typeof import("../../claude/claudeUsageRead").askClaudeUsage>>["limits"]
  > = JSON.parse(
    readFileSync(
      join(__dirname, "../../../../tests/fixtures/quota-credits/claude-usage.json"),
      "utf8",
    ),
  );
  const dir = scratchDir("client-allowance-");
  const reads: (string | undefined)[] = [];
  const read = () =>
    readClientAllowance(dir, Date.parse("2026-11-16T12:00:00Z"), async (options) => {
      reads.push(options.configDir);
      return { planWindows: true, limits, plan: "max" };
    });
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

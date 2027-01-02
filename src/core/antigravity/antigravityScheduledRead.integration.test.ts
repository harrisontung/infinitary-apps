import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ANTIGRAVITY_PROVIDER_ID } from "@shared/antigravity";
import { describe, expect, test, vi } from "vitest";
import type { AgyCommandPlay } from "../../../tests/helpers/agyCommandStandIn";
import { SAVED_ID, savedAccountVault } from "../../../tests/helpers/antigravitySavedAccount";
import { freshDatabase as openInMemoryDatabase } from "../../../tests/helpers/database";
import { deferred } from "../../../tests/helpers/deferred";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { buildModelsCatalog } from "../quota/catalog";
import { PushedQuotaStore } from "../quota/pushedQuota";
import { QuotaService } from "../quota/quotaService";
import { AntigravityHome } from "./antigravityHome";
import { AntigravityAllowance, antigravityAccounts, type UsageRead } from "./antigravityUsage";

describe("the Antigravity allowance on the quota schedule", () => {
  // Intent: issue 855 - the allowance is read when the quota schedule asks, as
  // Claude's and Codex's are, with no turn and no press.
  test("is read for the active account when the home's quota service starts its schedule", async () => {
    const vault = savedAccountVault();
    await vault.status(SAVED_ID);
    const reads: (string | undefined)[] = [];
    const home = new AntigravityHome({
      readUsage: async (account): Promise<UsageRead> => {
        reads.push(account?.id);
        return { status: "unreadable", detail: "not read here" };
      },
    });
    const quota = new QuotaService({
      refresh: async () => {
        throw new Error("no sensor here");
      },
      db: openInMemoryDatabase(),
      broadcast: () => {},
    });
    home.connect(vault, new PushedQuotaStore(), quota, () => {}, {
      served: { refresh: async () => undefined },
      accountsDir: scratchDir("infinitary-vault-"),
    });

    await quota.refresh("startup").catch(() => undefined);
    await vi.waitFor(() => expect(reads).toEqual([SAVED_ID]));

    await quota.refresh("demand").catch(() => undefined);
    await quota.refresh("interval").catch(() => undefined);
    // The second scheduled ask comes within five minutes of the first read.
    expect(reads).toEqual([SAVED_ID]);
  });
});

/** Lets every step already able to run do so; a held read or check stays held. */
const settleSteps = () => new Promise<void>((resolve) => setImmediate(resolve));

// Intent: the maintainers' review of #1898 - agy renews its one sign-in token
// in any run, and two runs renewing at once can lose it (#1789), so the
// schedule's read and the offer check never run together.
describe("the schedule's read and the offer check", () => {
  async function world() {
    const vault = savedAccountVault();
    await vault.status(SAVED_ID);
    const runs: string[] = [];
    const read = deferred<void>();
    const check = deferred<void>();
    const home = new AntigravityHome({
      readUsage: async (): Promise<UsageRead> => {
        runs.push("read starts");
        await read.promise;
        runs.push("read ends");
        return { status: "unreadable", detail: "not read here" };
      },
    });
    vi.spyOn(home.backend, "checkOffers").mockImplementation(async () => {
      runs.push("check starts");
      await check.promise;
      runs.push("check ends");
      return { outcome: "skipped", why: "missing" };
    });
    home.connect(
      vault,
      new PushedQuotaStore(),
      { latest: () => undefined, refresh: async () => undefined },
      () => {},
      { served: { refresh: async () => undefined }, accountsDir: scratchDir("infinitary-vault-") },
    );
    await home.settled();
    return { home, runs, read, check };
  }

  test("starts the read only once a running offer check has ended", async () => {
    const { home, runs, read, check } = await world();
    const checking = home.checkOffers();
    await vi.waitFor(() => expect(runs).toEqual(["check starts"]));

    home.scheduled();
    await settleSteps();
    expect(runs).toEqual(["check starts"]);

    // The waiting run starts before any later event can ask for another one.
    check.resolve();
    await settleSteps();
    expect(runs).toEqual(["check starts", "check ends", "read starts"]);
    read.resolve();
    await checking;
  });

  test.each([
    ["the background check", (home: AntigravityHome) => home.checkOffers()],
    ["Check for new models", (home: AntigravityHome) => home.checkAccount(SAVED_ID)],
  ])("starts %s only once a running read has ended", async (_name, ask) => {
    const { home, runs, read, check } = await world();
    home.scheduled();
    await vi.waitFor(() => expect(runs).toEqual(["read starts"]));

    const checking = ask(home);
    await settleSteps();
    expect(runs).toEqual(["read starts"]);

    read.resolve();
    await settleSteps();
    expect(runs).toEqual(["read starts", "read ends", "check starts"]);
    check.resolve();
    await checking;
    expect(runs).toEqual(["read starts", "read ends", "check starts", "check ends"]);
  });
});

// Intent: the maintainers' review of #1898 - the schedule has just asked every
// other provider, so showing the read it started asks none of them again.
describe("showing the schedule's read", () => {
  test("shows the reading on the home without asking the other providers again", async () => {
    const vault = savedAccountVault();
    await vault.status(SAVED_ID);
    const read = deferred<void>();
    const home = new AntigravityHome({
      readUsage: async (): Promise<UsageRead> => {
        await read.promise;
        return {
          status: "ok",
          windows: [{ windowId: "model:gemini:7d", utilization: 0.25, at: 1_800_000_000_000 }],
        };
      },
    });
    const sensor = vi.fn(async () => {
      const snapshot = {
        generatedAt: "2027-01-15T08:00:00Z",
        fetchedAt: 1_800_000_000_000,
        providers: [],
      };
      return { snapshot, catalog: buildModelsCatalog([], [], snapshot.generatedAt) };
    });
    const quota = new QuotaService({
      refresh: sensor,
      db: openInMemoryDatabase(),
      broadcast: () => {},
    });
    home.connect(vault, new PushedQuotaStore(), quota, () => {}, {
      served: { refresh: async () => undefined },
      accountsDir: scratchDir("infinitary-vault-"),
    });

    await quota.refresh("interval");
    read.resolve();

    await vi.waitFor(() =>
      expect(quota.latest()?.providers).toMatchObject([
        { accountId: SAVED_ID, windows: [{ percentRemaining: 75 }] },
      ]),
    );
    await settleSteps();
    expect(sensor).toHaveBeenCalledTimes(1);
  });

  // Intent: the review of #1898 - a press can keep a newer reading while the
  // scheduled one waits for the other providers to be shown.
  test("keeps a newer reading taken while the scheduled one waited", async () => {
    const vault = savedAccountVault();
    await vault.status(SAVED_ID);
    const sensed = deferred<void>();
    const reading = (utilization: number, at: number) => ({
      windowId: "model:gemini:7d",
      utilization,
      at,
    });
    const home = new AntigravityHome({
      readUsage: async (): Promise<UsageRead> => ({
        status: "ok",
        windows: [reading(0.25, 1_800_000_000_000)],
      }),
    });
    const pushed = new PushedQuotaStore();
    const quota = new QuotaService({
      refresh: async () => {
        await sensed.promise;
        const generatedAt = "2027-01-15T08:00:00Z";
        return {
          snapshot: {
            generatedAt,
            fetchedAt: 1_800_000_000_000,
            providers: [],
          },
          catalog: buildModelsCatalog([], [], generatedAt),
        };
      },
      db: openInMemoryDatabase(),
      broadcast: () => {},
    });
    home.connect(vault, pushed, quota, () => {}, {
      served: { refresh: async () => undefined },
      accountsDir: scratchDir("infinitary-vault-"),
    });

    const refreshing = quota.refresh("interval");
    await vi.waitFor(() => expect(pushed.windowsFor(SAVED_ID)).toHaveLength(1));
    await settleSteps();
    pushed.replace(SAVED_ID, [reading(0.6, 1_800_000_060_000)]);
    sensed.resolve();
    await refreshing;
    await settleSteps();

    expect(quota.latest()?.providers).toMatchObject([
      { accountId: SAVED_ID, windows: [{ percentRemaining: 40 }] },
    ]);
  });
});

const STAND_IN = join(import.meta.dirname, "../../../tests/helpers/agyCommandStandIn.ts");

const USAGE_REPORT = join(
  import.meta.dirname,
  "../../../tests/fixtures/antigravity/usage-report.json",
);

/** What `agy --version` can answer, and whether a Mac may read with nobody there. */
const VERSIONS: { named: string; answer: AgyCommandPlay; mayReadUnasked: boolean }[] = [
  { named: "1.5.28", answer: { stdout: "1.5.28\n" }, mayReadUnasked: false },
  { named: "1.6.0", answer: { stdout: "1.6.0\n" }, mayReadUnasked: false },
  { named: "1.6.1", answer: { stdout: "1.6.1\n" }, mayReadUnasked: true },
  { named: "1.7.0", answer: { stdout: "1.7.0\n" }, mayReadUnasked: true },
  { named: "2.0.0", answer: { stdout: "2.0.0\n" }, mayReadUnasked: true },
  { named: "no version", answer: { stdout: "agy\n" }, mayReadUnasked: false },
  { named: "a failed answer", answer: { stdout: "1.6.1\n", exit: 1 }, mayReadUnasked: false },
  { named: "a prerelease", answer: { stdout: "1.6.1-rc.1\n" }, mayReadUnasked: false },
  {
    named: "a sentence naming a version",
    answer: { stdout: "version unknown; update to 1.6.1\n" },
    mayReadUnasked: false,
  },
];

type LoggedRun = { args: string[] };

/** The first argument of one run the stand-in logged. */
function firstArgument(line: string): string | undefined {
  // The stand-in writes every line it logs for a run with its arguments.
  const run = JSON.parse(line) as LoggedRun;
  return run.args[0];
}

const PLATFORMS = ["darwin", "linux", "win32"] as const;

// Intent: the maintainers' review of #1898 - before agy 1.6.1 one run renewing
// the sign-in can lose it on a Mac, so no read starts there with nobody asking
// unless the program names 1.6.1 or later; turns, presses, Linux and Windows
// read as before.
describe("the agy version a read with nobody there needs", () => {
  function world(platform: NodeJS.Platform, version: AgyCommandPlay) {
    const dir = scratchDir("infinitary-agy-version-");
    const scenarioPath = join(dir, "scenario.json");
    const logPath = join(dir, "agy-log.jsonl");
    writeFileSync(
      scenarioPath,
      JSON.stringify({ version, print: { stdout: readFileSync(USAGE_REPORT, "utf8") } }),
    );
    writeFileSync(logPath, "");
    const geminiDir = join(dir, "home", ".gemini");
    mkdirSync(join(geminiDir, "antigravity-cli"), { recursive: true });
    writeFileSync(join(geminiDir, "antigravity-cli", "antigravity-oauth-token"), "{}");
    let scheduled: Promise<unknown> | undefined;
    const kept = deferred<void>();
    const account = { enabled: true, signedOut: false, active: SAVED_ID };
    const allowance = new AntigravityAllowance({
      accounts: antigravityAccounts(
        () => [{ id: SAVED_ID, providerId: ANTIGRAVITY_PROVIDER_ID, enabled: account.enabled }],
        () => account.signedOut,
        () => geminiDir,
      ),
      activeAccountId: () => account.active,
      record: () => kept.resolve(),
      launch: () => ({ command: process.execPath, args: [STAND_IN, scenarioPath, logPath] }),
      platform,
      every: () => () => {},
      apartFromOfferChecks: (read) => {
        const run = read();
        scheduled = run;
        return run;
      },
    });
    /** The first argument of every program run, in order. */
    const runs = () => readFileSync(logPath, "utf8").split("\n").filter(Boolean).map(firstArgument);
    const scheduleEnds = async () => {
      await vi.waitFor(() => expect(scheduled).toBeDefined());
      await scheduled;
    };
    return { allowance, account, runs, kept: kept.promise, scheduleEnds };
  }

  const cases = PLATFORMS.flatMap((platform) =>
    VERSIONS.map((version) => ({ platform, ...version })),
  );

  test.each(cases)("on $platform with $named", async ({ platform, answer, mayReadUnasked }) => {
    const unasked = world(platform, answer);
    unasked.allowance.onSchedule();
    await unasked.scheduleEnds();
    const versionAsked = platform === "darwin" ? ["--version"] : [];
    expect(unasked.runs()).toEqual(
      platform !== "darwin" || mayReadUnasked ? [...versionAsked, "usage", "-p"] : ["--version"],
    );

    const turn = world(platform, answer);
    turn.allowance.onTurn(true);
    await turn.kept;
    expect(turn.runs()).toEqual(["usage", "-p"]);

    const press = world(platform, answer);
    expect(await press.allowance.onPress()).toBe(true);
    expect(press.runs()).toEqual(["usage", "-p"]);
  });

  test("reads for a turn that joins the scheduled read on an older Mac program", async () => {
    const { allowance, runs, kept } = world("darwin", { stdout: "1.6.0\n" });
    allowance.onSchedule();
    allowance.onTurn(true);

    await kept;
    expect(runs()).toEqual(["--version", "usage", "-p"]);
  });

  test.each([
    { change: "paused", apply: { enabled: false } },
    { change: "marked signed out", apply: { signedOut: true } },
    { change: "switched away from", apply: { active: "another" } },
  ])("starts no usage run for an account $change while the version is asked", async ({ apply }) => {
    const { allowance, account, runs, scheduleEnds } = world("darwin", { stdout: "1.6.1\n" });
    allowance.onSchedule();
    // The version program is still starting, so the change lands before its answer.
    Object.assign(account, apply);

    await scheduleEnds();
    expect(runs()).toEqual(["--version"]);
  });
});

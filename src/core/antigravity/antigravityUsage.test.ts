import { ANTIGRAVITY_PROVIDER_ID } from "@shared/antigravity";
import { describe, expect, it, test, vi } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
import type { PushedWindow } from "../quota/pushedQuota";
import {
  type AntigravityAccount,
  AntigravityAllowance,
  type AntigravityAllowanceDeps,
  antigravityAccounts,
  type UsageRead,
} from "./antigravityUsage";

/**
 * Intent: INF-7957's approved plan - the Antigravity allowance is read
 * "every five minutes while work runs and on the person's press, never the
 * sign-in token", never while signed out, and the reading is kept for the
 * account so Subscriptions shows it with its age.
 */

const WEEKLY: PushedWindow = {
  windowId: "seven_day",
  status: "allowed",
  utilization: 0.25,
  resetsAt: 1_800_000_000_000,
  at: 1_799_000_000_000,
};

function allowance(
  accounts: { id: string; providerId: string; enabled: boolean }[],
  extra: Partial<AntigravityAllowanceDeps> = {},
) {
  const signedOut = new Set<string>();
  const recorded: [string, PushedWindow][] = [];
  let release: (read: UsageRead) => void = () => {};
  const read = vi.fn(
    (_account?: AntigravityAccount) =>
      new Promise<UsageRead>((resolve) => {
        release = resolve;
      }),
  );
  const subject = new AntigravityAllowance({
    accounts: antigravityAccounts(
      () => accounts,
      (id) => signedOut.has(id),
    ),
    record: (accountId, windows) => {
      for (const window of windows) recorded.push([accountId, window]);
    },
    read,
    ...extra,
  });
  return { subject, read, recorded, signedOut, answer: (value: UsageRead) => release(value) };
}

describe("the Antigravity allowance", () => {
  it("reads once per press, and keeps the reading for the Antigravity account", async () => {
    const world = allowance([
      { id: "acct_codex", providerId: "openai-codex", enabled: true },
      { id: "acct_agy", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true },
    ]);

    const first = world.subject.onPress();
    // A second press while the report runs shares it.
    const second = world.subject.onPress();
    world.answer({ status: "ok", windows: [WEEKLY] });

    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(world.read).toHaveBeenCalledTimes(1);
    expect(world.recorded).toEqual([["acct_agy", WEEKLY]]);
  });

  it("never runs the report while the account is signed out, or with no account", async () => {
    const world = allowance([
      { id: "acct_agy", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true },
    ]);
    world.signedOut.add("acct_agy");

    expect(await world.subject.onPress()).toBe(false);
    expect(await allowance([]).subject.onPress()).toBe(false);
    expect(world.read).not.toHaveBeenCalled();
  });

  it("keeps the last reading when a report cannot be read", async () => {
    const world = allowance([
      { id: "acct_agy", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true },
    ]);

    const pressed = world.subject.onPress();
    world.answer({ status: "unreadable", detail: "exit 1" });

    expect(await pressed).toBe(false);
    expect(world.recorded).toEqual([]);
  });

  // Intent: issue 855 - with no turn and no press, the active account is read
  // on the quota schedule, at most once in five minutes, and a running turn's
  // own timer is left to read.
  test("reads the active account on the quota schedule, at most once in five minutes", async () => {
    let now = 1_800_000_000_000;
    const world = allowance(
      [
        { id: "acct_agy", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true },
        { id: "acct_other", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true },
      ],
      { now: () => now, activeAccountId: () => "acct_agy" },
    );

    world.subject.onSchedule();
    expect(world.read).toHaveBeenCalledTimes(1);
    expect(world.read.mock.calls[0]?.[0]?.id).toBe("acct_agy");
    world.answer({ status: "ok", windows: [WEEKLY] });
    await vi.waitFor(() => expect(world.recorded).toHaveLength(1));

    now += 60_000;
    world.subject.onSchedule();
    expect(world.read).toHaveBeenCalledTimes(1);

    // A tick a few seconds early still reads: the interval and the clock drift apart.
    now += 3 * 60_000 + 55_000;
    world.subject.onSchedule();
    expect(world.read).toHaveBeenCalledTimes(2);
  });

  test("counts a read that failed as a try, so a signed-in account that cannot be read is asked once in five minutes", async () => {
    let now = 1_800_000_000_000;
    const world = allowance(
      [{ id: "acct_agy", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true }],
      { now: () => now, activeAccountId: () => "acct_agy" },
    );

    vi.useFakeTimers();
    try {
      world.subject.onSchedule();
      world.answer({ status: "unreadable", detail: "exit 1" });
      // Lets the failed read finish, so the next ask meets the throttle and not the read in flight.
      await vi.advanceTimersByTimeAsync(0);
      now += 60_000;
      world.subject.onSchedule();
      expect(world.read).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test("leaves the schedule alone while a turn runs, since the turn's own timer reads", async () => {
    let now = 0;
    const world = allowance(
      [{ id: "acct_agy", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true }],
      { now: () => now, every: () => () => {}, activeAccountId: () => "acct_agy" },
    );
    world.subject.onTurn(true);
    world.answer({ status: "ok", windows: [WEEKLY] });
    await vi.waitFor(() => expect(world.recorded).toHaveLength(1));

    // Past the five minutes the schedule's own throttle waits for: only the turn holds it back.
    now += 6 * 60_000;
    world.subject.onSchedule();
    expect(world.read).toHaveBeenCalledTimes(1);

    world.subject.onTurn(false);
    world.subject.onSchedule();
    expect(world.read).toHaveBeenCalledTimes(2);
  });

  // Intent: the review of #1898 - a scheduled read that waited for the offer
  // check is still idle and signed in when its program starts, and a turn that
  // asked meanwhile is still answered.
  function heldBack(extra: Partial<AntigravityAllowanceDeps> = {}) {
    const account = {
      id: "acct_agy",
      providerId: ANTIGRAVITY_PROVIDER_ID,
      enabled: true,
    };
    const offerCheck = deferred<void>();
    const world = allowance([account], {
      every: () => () => {},
      activeAccountId: () => "acct_agy",
      apartFromOfferChecks: async (read) => {
        await offerCheck.promise;
        return read();
      },
      ...extra,
    });
    return { ...world, account, checkEnds: () => offerCheck.resolve() };
  }

  test.each([
    [
      "is paused",
      (world: ReturnType<typeof heldBack>) => {
        world.account.enabled = false;
      },
    ],
    ["signs out", (world: ReturnType<typeof heldBack>) => void world.signedOut.add("acct_agy")],
    [
      "starts a turn just after a reading",
      (world: ReturnType<typeof heldBack>) => world.subject.onTurn(true),
    ],
  ])("drops a waiting scheduled read when the account %s", async (_name, change) => {
    const world = heldBack({ now: () => 1_800_000_000_000 });
    const pressed = world.subject.onPress();
    world.answer({ status: "ok", windows: [WEEKLY] });
    await pressed;

    world.subject.onSchedule();
    change(world);
    world.checkEnds();
    await new Promise((resolve) => setImmediate(resolve));

    expect(world.read).toHaveBeenCalledTimes(1);
  });

  test("still reads for a turn that joins a waiting scheduled read", async () => {
    const workingReads = vi.fn();
    const world = heldBack({ onWorkingRead: workingReads });

    world.subject.onSchedule();
    world.subject.onTurn(true);
    world.checkEnds();
    await vi.waitFor(() => expect(world.read).toHaveBeenCalledTimes(1));
    world.answer({ status: "ok", windows: [WEEKLY] });

    await vi.waitFor(() => expect(workingReads).toHaveBeenCalledTimes(1));
  });

  it("reads every five minutes while a turn runs, and stops when the last turn ends", async () => {
    let now = 0;
    let tick: (() => void) | undefined;
    let interval: number | undefined;
    const stopped = vi.fn();
    const workingReads = vi.fn();
    const world = allowance(
      [{ id: "acct_agy", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true }],
      {
        now: () => now,
        every: (run, ms) => {
          tick = run;
          interval = ms;
          return stopped;
        },
        onWorkingRead: workingReads,
      },
    );

    // The first turn reads at once, since nothing was read yet.
    world.subject.onTurn(true);
    expect(interval).toBe(300_000);
    expect(world.read).toHaveBeenCalledTimes(1);
    world.answer({ status: "ok", windows: [WEEKLY] });
    await vi.waitFor(() => expect(workingReads).toHaveBeenCalledTimes(1));

    // A second crewmate's turn shares the same timer and reads nothing new.
    world.subject.onTurn(true);
    expect(world.read).toHaveBeenCalledTimes(1);

    now = 300_000;
    tick?.();
    expect(world.read).toHaveBeenCalledTimes(2);
    world.answer({ status: "ok", windows: [WEEKLY] });
    await vi.waitFor(() => expect(workingReads).toHaveBeenCalledTimes(2));

    world.subject.onTurn(false);
    expect(stopped).not.toHaveBeenCalled();
    world.subject.onTurn(false);
    expect(stopped).toHaveBeenCalledTimes(1);
  });

  it("a turn that starts within five minutes of the last reading waits for the timer", async () => {
    let now = 0;
    const world = allowance(
      [{ id: "acct_agy", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true }],
      {
        now: () => now,
        every: () => () => {},
      },
    );

    const pressed = world.subject.onPress();
    world.answer({ status: "ok", windows: [WEEKLY] });
    await pressed;

    now = 299_999;
    world.subject.onTurn(true);
    expect(world.read).toHaveBeenCalledTimes(1);
    world.subject.onTurn(false);

    now = 300_000;
    world.subject.onTurn(true);
    expect(world.read).toHaveBeenCalledTimes(2);
  });

  // INF-9071 part 3: working reads touch only the active account; press reads
  // all enabled signed-in accounts sequentially; active run-out reads other
  // accounts once per episode.
  it("reads only the active account during turns, all enabled accounts on press, and others once on active run-out", async () => {
    const called: string[] = [];
    const recorded: [string, PushedWindow][] = [];
    const onWorkingRead = vi.fn();
    let active: string | undefined = "acct_a";
    const subject = new AntigravityAllowance({
      accounts: antigravityAccounts(
        () => [
          { id: "acct_a", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true },
          { id: "acct_b", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: true },
          { id: "acct_c", providerId: ANTIGRAVITY_PROVIDER_ID, enabled: false },
        ],
        () => false,
      ),
      activeAccountId: () => active,
      record: (id, windows) => {
        for (const window of windows) recorded.push([id, window]);
      },
      onWorkingRead,
      read: async (account) => {
        if (account) called.push(account.id);
        return { status: "ok", windows: [WEEKLY] };
      },
      every: () => () => {},
    });

    // Working turn reads only the active account.
    subject.onTurn(true);
    await vi.waitFor(() => expect(onWorkingRead).toHaveBeenCalledTimes(1));
    expect(called).toEqual(["acct_a"]);
    subject.onTurn(false);

    // Active run-out reads other enabled accounts once for the episode.
    called.length = 0;
    expect(await subject.onActiveRunOut("acct_a")).toBe(true);
    expect(called).toEqual(["acct_b"]);
    expect(onWorkingRead).toHaveBeenCalledTimes(2);

    // Repeating run-out in the same episode does not re-read.
    called.length = 0;
    expect(await subject.onActiveRunOut("acct_a")).toBe(false);
    expect(called).toEqual([]);

    // After the cut-off clears, a new run-out reads once more.
    subject.clearRunOut("acct_a");
    expect(await subject.onActiveRunOut("acct_a")).toBe(true);
    expect(called).toEqual(["acct_b"]);

    // Person's press reads all enabled signed-in accounts, active first.
    called.length = 0;
    active = "acct_b";
    expect(await subject.onPress()).toBe(true);
    expect(called).toEqual(["acct_b", "acct_a"]);
    expect(recorded.filter(([id]) => id === "acct_c")).toEqual([]);
  });
});

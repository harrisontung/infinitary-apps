import { spawn } from "node:child_process";
import { join } from "node:path";
import { ANTIGRAVITY_PROVIDER_ID } from "@shared/antigravity";
import { keepsOneAccount } from "@shared/providers";
import { hostEnv } from "../hostEnv";
import { killGroup } from "../jobs/jobManager";
import { windowsJobs } from "../placed/windowsProcesses";
import { hostPlatform } from "../platform";
import type { PushedWindow } from "../quota/pushedQuota";
import { resolveAgyExecutable } from "./agyExecutable";
import {
  agyOwnHome,
  buildAgyFolderLaunch,
  dropAgyOwnSignInLink,
  hasAntigravityTokenFile,
  linkAgyOwnSignIn,
  prepareAntigravityReadHome,
  removeAntigravityReadHome,
  usageEnv,
} from "./antigravityFolder";
import {
  type AgyRun,
  namesUnattendedVersion,
  parseUsageGroups,
  parseUsageReport,
  type ScheduledRead,
  spentHold,
  type UsageGroup,
  windowGroups,
} from "./usageReport";

export { usageEnv };

/**
 * The Antigravity allowance (INF-7957, the captain's approved plan;
 * docs/antigravity-client.md, "The allowance"). The program's own
 * print-mode usage report (`agy -p /usage --output-format json`) answers
 * without starting a turn, spending any of the plan or leaving a
 * conversation behind, so it is the one read: it runs on the quota
 * schedule like Claude's and Codex's (at start and every five minutes, at
 * most once in five minutes; on a Mac only from agy 1.6.1), every five minutes while a crewmate's turn
 * runs on the program and whenever the person opens Subscriptions or
 * presses Recheck allowance, never while the account is
 * signed out and with the program's own automatic update switched off for
 * the run. Nothing here reads the program's saved sign-in or calls Google.
 *
 * A read starts nothing of the person's (#716, INF-10041's lab): the
 * program starts every tool server named in its home's `~/.gemini`, so it
 * runs in a home of the app's own; a signed-out print-mode run opens
 * Google's sign-in in the browser, so the program's `agy usage` subcommand,
 * which exits at once when signed out and opens nothing, goes before the
 * report (a scheduled Mac read asks the version before both); and
 * the program never stops the servers it starts, so each run gets a process
 * group of its own, stopped whole when the run ends.
 */

/** How long the program may take to answer; its own limit, `--print-timeout`, is shorter. */
const REPORT_WAIT_MS = 30_000;

/** How long the sign-in check may take; a signed-out program answers within a second or two. */
const CHECK_WAIT_MS = 15_000;

/** The program's own limit on the report, passed as `--print-timeout`. */
const PRINT_TIMEOUT = "20s";

/** How long a stopped report may take to exit before it is killed. */
export const STOP_GRACE_MS = 2_000;

/** More output than a usage report ever prints: the read stops there. */
const REPORT_OUTPUT_MAX_BYTES = 1024 * 1024;

/** The sign-in check: exits non-zero with no browser when the program has no usable sign-in. */
const USAGE_CHECK_ARGS = ["usage", "--json"] as const;

const USAGE_REPORT_ARGS = [
  "-p",
  "/usage",
  "--output-format",
  "json",
  "--print-timeout",
  PRINT_TIMEOUT,
] as const;

type AgyUsageProgram = { command: string; args: string[] };

/**
 * The program a read starts, found in the person's own environment; the read
 * adds its arguments. A stand-in replaces it in tests.
 */
export type AgyUsageLaunch = (env: NodeJS.ProcessEnv) => AgyUsageProgram | undefined;

export const defaultAgyUsageLaunch: AgyUsageLaunch = (env) => {
  const command = resolveAgyExecutable(env);
  return command ? { command, args: [] } : undefined;
};

/** What one read found: the plan's windows, or why there are none. */
export type UsageRead =
  /** `groups`: every model group the report names, with its limits of any window (`parseUsageGroups`). */
  | { status: "ok"; windows: PushedWindow[]; groups?: UsageGroup[] }
  | { status: "missing" }
  | { status: "unreadable"; detail: string };

/**
 * Runs the program's sign-in check and then its usage report once, in a
 * home of the app's own, and reads the report's windows.
 */
export async function readUsageReport(options: {
  launch?: AgyUsageLaunch;
  env?: NodeJS.ProcessEnv;
  /** The folder account's `.gemini` directory (`<account>/home/.gemini`); sets HOME/USERPROFILE and file-token storage. */
  geminiDir?: string;
  /** A Terminal-sign-in account's read home (`<account>/usage-home`), made afresh for the read and removed after it. */
  readHome?: string;
  platform?: NodeJS.Platform;
  /** For a read that may have nobody there. */
  scheduled?: ScheduledRead;
  waitMs?: number;
  now?: () => number;
}): Promise<UsageRead> {
  const baseEnv = options.env ?? hostEnv();
  const platform = options.platform ?? hostPlatform();
  const program = (options.launch ?? defaultAgyUsageLaunch)(baseEnv);
  if (!program) return { status: "missing" };
  let env: NodeJS.ProcessEnv;
  if (options.geminiDir) {
    env = buildAgyFolderLaunch({
      kind: "usage",
      baseArgs: [],
      geminiDir: options.geminiDir,
      env: baseEnv,
      platform,
    }).env;
  } else if (options.readHome) {
    try {
      prepareAntigravityReadHome(options.readHome, agyOwnHome(baseEnv, platform), platform);
      // On agy's own sign-in, a sign-in agy keeps as a file is linked in, never read.
      if (keepsOneAccount(ANTIGRAVITY_PROVIDER_ID))
        linkAgyOwnSignIn(join(options.readHome, ".gemini"), baseEnv, platform);
    } catch (caught) {
      // i18n-exempt: a log detail for developers
      return { status: "unreadable", detail: `read home: ${(caught as Error).message}` };
    }
    env = {
      ...usageEnv(baseEnv),
      HOME: options.readHome,
      ...(platform === "win32" ? { USERPROFILE: options.readHome } : {}),
    };
  } else {
    // i18n-exempt: a log detail for developers
    return { status: "unreadable", detail: "no home of the app's own to read in" };
  }
  try {
    const held = await heldBeforeReport({
      program,
      env,
      platform,
      scheduled: options.scheduled,
    });
    if (held) return held;
    const output = await runAgy(
      program.command,
      [...program.args, ...USAGE_REPORT_ARGS],
      env,
      options.waitMs ?? REPORT_WAIT_MS,
    );
    if (output instanceof Error) return { status: "unreadable", detail: output.message };
    // i18n-exempt: a log detail for developers
    if (output.code !== 0)
      return { status: "unreadable", detail: `exit ${output.code ?? "signal"}` };
    const windows = parseUsageReport(output.stdout, (options.now ?? Date.now)());
    const groups = parseUsageGroups(output.stdout);
    // i18n-exempt: a log detail for developers
    return windows
      ? { status: "ok", windows, ...(groups ? { groups } : {}) }
      : { status: "unreadable", detail: "no plan windows" };
  } finally {
    if (!options.geminiDir && options.readHome) {
      dropAgyOwnSignInLink(join(options.readHome, ".gemini"));
      try {
        removeAntigravityReadHome(options.readHome);
      } catch {
        // The next read makes the home afresh.
      }
    }
  }
}

type BeforeReport = {
  program: AgyUsageProgram;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  scheduled: ScheduledRead | undefined;
};

/**
 * Why the report must not run, if anything: on a Mac a read nobody asked for
 * needs a version new enough, and every read needs the sign-in check to pass.
 */
async function heldBeforeReport({
  program,
  env,
  platform,
  scheduled,
}: BeforeReport): Promise<UsageRead | undefined> {
  if (platform === "darwin" && scheduled?.unasked()) {
    const named = await runAgy(program.command, [...program.args, "--version"], env, CHECK_WAIT_MS);
    if (!scheduled.eligible()) {
      // i18n-exempt: a log detail for developers
      return { status: "unreadable", detail: "the account is no longer read" };
    }
    if (scheduled.unasked() && !namesUnattendedVersion(named)) {
      // i18n-exempt: a log detail for developers
      return { status: "unreadable", detail: "no unattended read on this version" };
    }
  }
  const checked = await runAgy(
    program.command,
    [...program.args, ...USAGE_CHECK_ARGS],
    env,
    CHECK_WAIT_MS,
  );
  if (checked instanceof Error) return { status: "unreadable", detail: checked.message };
  if (checked.code !== 0) {
    // i18n-exempt: a log detail for developers
    return { status: "unreadable", detail: `sign-in check exit ${checked.code ?? "signal"}` };
  }
  return undefined;
}

/**
 * Runs the program once in a process group of its own (on Windows, a job of
 * its own) and answers its exit code and output. When the run ends, by
 * its answer, its time limit or its output limit, the group is stopped whole.
 */
function runAgy(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  waitMs: number,
): Promise<AgyRun | Error> {
  const windows = hostPlatform() === "win32";
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        env,
        stdio: ["ignore", "pipe", "ignore"],
        detached: !windows,
        windowsHide: true,
      });
    } catch (caught) {
      resolve(caught as Error);
      return;
    }
    // The program may start a tool server before it joins its job; `lead`
    // puts what it already started in the job too. Its answer, the birth of
    // the program that leads the job, ties every later stop to this run.
    const group: RunGroup = {
      child,
      windows,
      led: windows && child.pid ? windowsJobs.lead(child.pid) : undefined,
    };
    let stdout = "";
    let bytes = 0;
    // A program that ignores SIGTERM is killed, and the read ends then even
    // when a program it started still holds its output open: "close" waits
    // for every holder of the pipe, so the pipe is let go here.
    let hard: NodeJS.Timeout | undefined;
    const stop = () => {
      stopGroup(group, "SIGTERM");
      hard ??= setTimeout(() => {
        stopGroup(group, "SIGKILL");
        child.stdout?.destroy();
        resolve({ code: null, stdout });
      }, STOP_GRACE_MS);
      hard.unref?.();
    };
    const timer = setTimeout(stop, waitMs);
    timer.unref?.();
    child.stdout?.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > REPORT_OUTPUT_MAX_BYTES) {
        stop();
        return;
      }
      stdout += chunk.toString("utf8");
    });
    child.once("error", (caught) => {
      clearTimeout(timer);
      clearTimeout(hard);
      resolve(caught);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      clearTimeout(hard);
      endLeftovers(group);
      resolve({ code, stdout });
    });
  });
}

type RunGroup = {
  child: ReturnType<typeof spawn>;
  windows: boolean;
  /** On Windows, the birth `WindowsJobs.lead` answered: the run leads a job of its own. */
  led: string | undefined;
};

/**
 * Stops the run's group. On Windows it ends the job this run leads, by the
 * leader's birth, since Windows may already have given an exited program's
 * number to another program or another owner's job; with no job of its own,
 * or one Windows would not end, only a program that has not exited is ended,
 * with its tree.
 */
function stopGroup(group: RunGroup, signal: NodeJS.Signals): void {
  if (!group.windows) {
    killGroup(group, signal);
    return;
  }
  const pid = group.child.pid;
  if (pid && group.led !== undefined && windowsJobs.end(pid, group.led)) return;
  if (group.child.exitCode === null && group.child.signalCode === null) {
    killGroup(group, signal);
  }
}

/**
 * The program never stops the tool servers it started, even when it exits
 * on its own, and one that ignores its closed input outlives it, so what is
 * left in its group is stopped as the run ends, and killed if it lingers.
 * Windows has no gentler stop, so the run's own job is ended whole at once.
 */
function endLeftovers(group: RunGroup): void {
  if (group.windows) {
    const pid = group.child.pid;
    if (pid && group.led !== undefined) windowsJobs.end(pid, group.led);
    return;
  }
  killGroup(group, "SIGTERM");
  setTimeout(() => killGroup(group, "SIGKILL"), STOP_GRACE_MS).unref?.();
}

/** How often the allowance is read while work runs on the program, and at most as often on the quota schedule. */
export const WORKING_READ_MS = 5 * 60_000;

/** A scheduled tick that lands a little early still counts as the five minutes passed. */
const SCHEDULE_SLACK_MS = 10_000;

export type AntigravityAccount = {
  id: string;
  enabled: boolean;
  signedOut: boolean;
  geminiDir?: string;
  readHome?: string;
};

export type AntigravityAllowanceDeps = {
  /**
   * The connected Antigravity accounts, each with whether a session found it
   * signed out, its folder when own-folder and the home a Terminal-sign-in
   * account's read runs in.
   */
  accounts: () => AntigravityAccount[];
  /**
   * The active Antigravity account's id (`AccountVault.pin`), or undefined when
   * none is active. When omitted (single-account unit tests), the first
   * enabled signed-in account stands in as active.
   */
  activeAccountId?: () => string | undefined;
  /**
   * Keeps a reading's windows for the account, dropping any it no longer
   * names (`PushedQuotaStore.replace`): the report names every window.
   */
  record: (accountId: string, windows: readonly PushedWindow[]) => void;
  /**
   * Called once per successful reading after its windows are recorded, so a
   * hold can end when room returns: `groups` holds every model group the
   * report named with all its limits, the five-hour one too, when the read
   * gave them.
   */
  onReading?: (
    accountId: string,
    windows: readonly PushedWindow[],
    groups?: readonly UsageGroup[],
  ) => void;
  /** A background read (working turn or active run-out) kept a new reading, so the shown allowance can move. */
  onWorkingRead?: () => void;
  /**
   * The quota schedule's read kept a new reading, with no turn and no press:
   * shown without asking the other providers, which the schedule just did.
   */
  onIdleRead?: (accountId: string) => void;
  /**
   * Runs the schedule's read while no offer check runs: both renew agy's one
   * sign-in token, and two renewals at once can lose it (#1789).
   */
  apartFromOfferChecks?: <T>(read: () => Promise<T>) => Promise<T>;
  /** Called when a folder account's token file is missing before a usage read starts. */
  onSignedOut?: (accountId: string) => void;
  /** Optional stand-in launcher passed to the default `readUsageReport` when `read` is omitted. */
  launch?: AgyUsageLaunch;
  /** An explicit profile in tests (`hostPlatform`). */
  platform?: NodeJS.Platform;
  read?: (account?: AntigravityAccount) => Promise<UsageRead>;
  now?: () => number;
  /** Starts a repeating timer and answers how to stop it; a stand-in replaces it in tests. */
  every?: (run: () => void, ms: number) => () => void;
};

const defaultEvery = (run: () => void, ms: number) => {
  const timer = setInterval(run, ms);
  timer.unref?.();
  return () => clearInterval(timer);
};

/**
 * Reads the Antigravity allowance:
 * - On the quota schedule (start and every five minutes, `onSchedule`) and
 *   while work runs on the active account, reads the active account alone at
 *   most once in five minutes (a turn reads at its start when five minutes
 *   have passed).
 * - On the person's press (opening Intelligence, Refresh, or finishing a
 *   sign-in), reads every enabled signed-in Antigravity account, one at a time.
 * - When the active account runs out (`no_headroom`), reads the other enabled
 *   signed-in accounts once for that run-out episode so the switch card can
 *   name one with room.
 * Only one `agy -p /usage` process runs at a time.
 */
export class AntigravityAllowance {
  private pressInFlight: Promise<boolean> | undefined;
  private activeInFlight: Promise<string | undefined> | undefined;
  /** A turn's read waits on the one in flight, so that one may not be dropped for the turn. */
  private activeForTurn = false;
  private queue: Promise<void> | undefined;
  private lastReadAt: number | undefined;
  /** When a scheduled or turn-paced read of the active account last started, kept or not; a press does not set it. */
  private lastTryAt: number | undefined;
  private running = 0;
  private stopTimer: (() => void) | undefined;
  /** Active account ids whose current run-out episode already read other accounts. */
  private readonly runOutRead = new Set<string>();
  /** The model groups each account's latest reading named. */
  private readonly groups = new Map<string, UsageGroup[]>();

  constructor(private readonly deps: AntigravityAllowanceDeps) {}

  /**
   * Opening Subscriptions, pressing Refresh / Recheck allowance, or finishing
   * a sign-in: read every enabled signed-in Antigravity account once, active
   * first, sequentially. True when at least one new reading was kept.
   */
  onPress(): Promise<boolean> {
    if (this.pressInFlight) return this.pressInFlight;
    const targets = this.orderedCandidates();
    if (targets.length === 0) return Promise.resolve(false);
    const activeId = this.activeId();
    const run = this.enqueue(async () => {
      let keptAny = false;
      for (const account of targets) {
        const kept = await this.readOne(account);
        if (kept) {
          keptAny = true;
          if (activeId === undefined || account.id === activeId) {
            this.lastReadAt = (this.deps.now ?? Date.now)();
          }
        }
      }
      return keptAny;
    }).finally(() => {
      if (this.pressInFlight === run) this.pressInFlight = undefined;
    });
    this.pressInFlight = run;
    return run;
  }

  /**
   * The active Antigravity account ran out (`no_headroom`): read the other
   * enabled signed-in Antigravity accounts once for this run-out episode so
   * the switch card can name one with room. Returns true when at least one
   * new reading was kept.
   */
  onActiveRunOut(activeAccountId: string): Promise<boolean> {
    if (this.runOutRead.has(activeAccountId)) return Promise.resolve(false);
    this.runOutRead.add(activeAccountId);
    const others = this.deps
      .accounts()
      .filter(
        (candidate) =>
          candidate.enabled && !candidate.signedOut && candidate.id !== activeAccountId,
      );
    if (others.length === 0) return Promise.resolve(false);
    return this.enqueue(async () => {
      let keptAny = false;
      for (const account of others) {
        if (await this.readOne(account)) keptAny = true;
      }
      if (keptAny) this.deps.onWorkingRead?.();
      return keptAny;
    });
  }

  /**
   * A crewmate's turn on the account, on `model`, ended the way the program
   * ends a failed one: read that account now and answer what the reading
   * holds (`spentHold`): when the model's group's spent limit resets, with
   * the group's name, or for a model no group names when the account's
   * does; undefined when the reading shows room, names no reset ahead or
   * cannot be taken. Only the reading decides, never the turn's words
   * (docs/antigravity-client.md, "A reached limit").
   */
  spentUntil(
    accountId: string,
    model?: { id: string },
  ): Promise<{ resetsAt: number; limit?: string } | undefined> {
    const account = this.deps
      .accounts()
      .find((candidate) => candidate.id === accountId && candidate.enabled && !candidate.signedOut);
    if (!account) return Promise.resolve(undefined);
    return this.enqueue(async () => {
      const read = await this.readOnce(account);
      if (!read) return undefined;
      const now = (this.deps.now ?? Date.now)();
      if (this.activeCandidate()?.id === accountId) this.lastReadAt = now;
      this.deps.onWorkingRead?.();
      return spentHold(read.groups ?? windowGroups(read.windows), model, now);
    });
  }

  /** The model groups the account's latest reading named; undefined before one named any. */
  lastGroups(accountId: string): readonly UsageGroup[] | undefined {
    return this.groups.get(accountId);
  }

  /** Clears the run-out read guard once an account is no longer cut off with `no_headroom`. */
  clearRunOut(accountId: string): void {
    this.runOutRead.delete(accountId);
  }

  /**
   * A crewmate's turn on the program started (true) or ended (false). While
   * any turn runs the active account's allowance is read every five minutes,
   * and a turn that starts more than five minutes after the last reading reads
   * at once. Inactive accounts are never read here.
   */
  onTurn(running: boolean): void {
    if (!running) {
      this.running = Math.max(0, this.running - 1);
      if (this.running === 0) {
        this.stopTimer?.();
        this.stopTimer = undefined;
      }
      return;
    }
    this.running += 1;
    if (this.running > 1) return;
    this.stopTimer = (this.deps.every ?? defaultEvery)(() => this.workingRead(), WORKING_READ_MS);
    const now = (this.deps.now ?? Date.now)();
    if (this.lastReadAt === undefined || now - this.lastReadAt >= WORKING_READ_MS) {
      this.workingRead();
    }
  }

  /**
   * The quota schedule asks for a reading (`QuotaService.scheduledListeners`), as it
   * does of Claude and Codex while no turn runs and nobody pressed: the
   * active account is read, at most once in five minutes, so a focus or a
   * wake right after a read asks nothing more of the program. While a turn
   * runs its own timer reads.
   */
  onSchedule(): void {
    if (this.running > 0) return;
    const now = (this.deps.now ?? Date.now)();
    if (this.lastTryAt !== undefined && now - this.lastTryAt < WORKING_READ_MS - SCHEDULE_SLACK_MS)
      return;
    this.lastTryAt = now;
    void this.readActive(true).then((read) => {
      if (read) this.deps.onIdleRead?.(read);
    });
  }

  private workingRead(): void {
    this.lastTryAt = (this.deps.now ?? Date.now)();
    void this.readActive().then((kept) => {
      if (kept) this.deps.onWorkingRead?.();
    });
  }

  private activeId(): string | undefined {
    return this.deps.activeAccountId ? this.deps.activeAccountId() : undefined;
  }

  private activeCandidate(): AntigravityAccount | undefined {
    const enabled = this.deps
      .accounts()
      .filter((candidate) => candidate.enabled && !candidate.signedOut);
    if (!this.deps.activeAccountId) return enabled[0];
    const active = this.deps.activeAccountId();
    return active ? enabled.find((candidate) => candidate.id === active) : undefined;
  }

  private orderedCandidates(): AntigravityAccount[] {
    const enabled = this.deps
      .accounts()
      .filter((candidate) => candidate.enabled && !candidate.signedOut);
    const active = this.activeId();
    if (!active) return enabled;
    return [
      ...enabled.filter((candidate) => candidate.id === active),
      ...enabled.filter((candidate) => candidate.id !== active),
    ];
  }

  /** Reads the active account; answers the account whose reading it kept. */
  private readActive(idle = false): Promise<string | undefined> {
    if (this.activeInFlight) {
      if (!idle) this.activeForTurn = true;
      return this.activeInFlight;
    }
    if (!this.activeCandidate()) return Promise.resolve(undefined);
    this.activeForTurn = !idle;
    const run = this.enqueue(async () => {
      // The account and the turns are judged when the program starts: waiting
      // for an earlier read or an offer check may have outlived both.
      const read = async () => {
        const account = this.activeCandidate();
        if (!account || (!this.activeForTurn && this.running > 0)) return undefined;
        const scheduled = {
          unasked: () => !this.activeForTurn,
          eligible: () => this.activeCandidate()?.id === account.id,
        };
        if (!(await this.readOne(account, scheduled))) return undefined;
        this.lastReadAt = (this.deps.now ?? Date.now)();
        return account.id;
      };
      const apart = idle ? this.deps.apartFromOfferChecks : undefined;
      return apart ? apart(read) : read();
    }).finally(() => {
      if (this.activeInFlight === run) this.activeInFlight = undefined;
    });
    this.activeInFlight = run;
    return run;
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue ? this.queue.then(work, work) : work();
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.queue = tail;
    void tail.finally(() => {
      if (this.queue === tail) this.queue = undefined;
    });
    return run;
  }

  private async readOne(account: AntigravityAccount, scheduled?: ScheduledRead): Promise<boolean> {
    return (await this.readOnce(account, scheduled)) !== undefined;
  }

  /** One read of the account, its windows recorded and told; undefined when it kept nothing. */
  private async readOnce(
    account: AntigravityAccount,
    scheduled?: ScheduledRead,
  ): Promise<Extract<UsageRead, { status: "ok" }> | undefined> {
    if (account.geminiDir && !hasAntigravityTokenFile(account.geminiDir)) {
      this.deps.onSignedOut?.(account.id);
      return undefined;
    }
    const read = await (
      this.deps.read ??
      (() =>
        readUsageReport({
          geminiDir: account.geminiDir,
          readHome: account.readHome,
          ...(this.deps.launch ? { launch: this.deps.launch } : {}),
          ...(this.deps.platform ? { platform: this.deps.platform } : {}),
          ...(scheduled ? { scheduled } : {}),
        }))
    )(account).catch(
      // i18n-exempt: a log detail for developers
      (): UsageRead => ({ status: "unreadable", detail: "the read failed" }),
    );
    if (read.status !== "ok") return undefined;
    if (read.groups) this.groups.set(account.id, read.groups);
    this.deps.record(account.id, read.windows);
    this.deps.onReading?.(account.id, read.windows, read.groups);
    return read;
  }
}

/** The vault accounts the allowance reads for. */
export function antigravityAccounts(
  list: () => { id: string; providerId: string; enabled: boolean }[],
  signedOut: (accountId: string) => boolean,
  geminiDir?: (accountId: string) => string | undefined,
  readHome?: (accountId: string) => string | undefined,
): () => AntigravityAccount[] {
  return () =>
    list()
      .filter((account) => account.providerId === ANTIGRAVITY_PROVIDER_ID)
      .map((account) => {
        const dir = geminiDir?.(account.id);
        const home = dir ? undefined : readHome?.(account.id);
        return {
          id: account.id,
          enabled: account.enabled,
          signedOut: signedOut(account.id),
          ...(dir ? { geminiDir: dir } : {}),
          ...(home ? { readHome: home } : {}),
        };
      });
}

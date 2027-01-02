import type { FmEvent } from "@shared/events";
import {
  HOME_ACCOUNT,
  HOME_STEPS,
  type HomeAtAnswer,
  type HomeAtOptions,
  type HomeAtStarted,
} from "@shared/homeAt";
import { computerOf, type JoinAtAnswer } from "@shared/joinByAddress";
import { addressParts } from "@shared/remoteLogin";
import type {
  SetUpAsk,
  SetUpJoinRefusal,
  SetUpRun,
  SetUpStop,
  SetUpWorking,
} from "@shared/setUpRun";

/** How long connecting waits for the first mate there to open, unless it waits for a login. */
const OPENS_WITHIN_MS = 60_000;
/**
 * How long it dials anew one whose door gives links before it can be reached, as
 * one still opening does; a computer that stays out of reach is soon said so.
 */
const REACHES_WITHIN_MS = 15_000;
const ASK_EVERY_MS = 2_000;
/** How long quitting waits for the step under way to hear it stops. */
const STOPS_WITHIN_MS = 3_000;

/** What signs in from here for one run, taken as it starts and kept to its end. */
export type SetUpEngine = {
  homeAt: (address: string, options: HomeAtOptions) => Promise<HomeAtAnswer>;
  cancelHomeAt: (address: string) => unknown;
  /** Asks the first mate there for a link, which the engine holds for `join`. */
  ask: (address: string) => Promise<JoinAtAnswer>;
  /**
   * Joins with that link: kept and not shown, as `firstMate`, or, at a new
   * install, straight on as the one the window shows, with none named.
   */
  join: () => Promise<{ ok: true; firstMate?: string } | { ok: false; refused: SetUpJoinRefusal }>;
};

export type SetUpRunsHost = {
  /** Null where nothing here may sign in to another computer now. */
  engine: () => SetUpEngine | null;
  /** The kept first mate whose public pin this is, by name; null for one not kept here. */
  nameOfHome: (pin: string, own: boolean) => string | null;
  changed: (run: SetUpRun | null) => void;
  /** It is ready and no window in front draws it. */
  ready: (run: Extract<SetUpRun, { at: "ready" }>) => void;
  /** Whether a window of this app is in front. */
  focused: () => boolean;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
  newId?: () => string;
};

/** One run, from its address to its end. */
type Job = {
  id: string;
  address: string;
  engine: SetUpEngine;
  /** What the person agreed to on the way, asked again with every later step; never the password. */
  agreed: HomeAtOptions;
  /** Something changed there, kept through every Ask again. */
  changed: boolean;
  cancelled: boolean;
  /** No window draws it any more; the step under way still ends before another run starts. */
  left: boolean;
  /** The step under way, settled once it ended. */
  step: Promise<void>;
};

/**
 * The setup of a first mate on another computer, held by the shell so it
 * goes on while Settings closes, the window reloads or another first mate
 * is shown (docs/first-launch.md, "Setting it up from here"). One runs at a
 * time. A question waits for its answer; Cancel, leaving and quitting stop
 * it at the next step. It ends joined to the kept list and not shown: the
 * window changes only on the person's press, except at a new install, which
 * has nothing else to show.
 */
export class SetUpRuns {
  private job: Job | null = null;
  private run: SetUpRun | null = null;
  /** The last run's step, which a new run waits out. */
  private ending: Promise<void> = Promise.resolve();
  private watched = false;
  private count = 0;

  constructor(private readonly host: SetUpRunsHost) {}

  current(): SetUpRun | null {
    return this.run;
  }

  /** A window starts over: none draws the run until one says so. */
  read(): SetUpRun | null {
    this.watched = false;
    return this.run;
  }

  /** One press; false when it no longer applies, as an answer to a run that ended. */
  ask(ask: SetUpAsk): boolean {
    if (ask.do === "watch") {
      this.watched = ask.on;
      return true;
    }
    if (ask.do === "start") return this.start(ask.address);
    const { job, run } = this;
    if (!job || !run || run.id !== ask.run) return false;
    switch (ask.do) {
      case "key":
        if (run.at !== "key") return false;
        job.agreed = { ...job.agreed, confirm: ask.line };
        return this.goOn(job);
      case "password":
        return run.at === "password" && this.goOn(job, ask.password);
      case "account":
        if (run.at !== "account") return false;
        job.agreed = { ...job.agreed, account: true };
        return this.goOn(job);
      case "again": {
        if (run.at !== "stopped") return false;
        job.cancelled = false;
        const started = run.started;
        if (!started) return this.goOn(job);
        job.step = this.connect(job, started);
        return true;
      }
      case "cancel":
        if (run.at !== "working" || run.cancelling) return false;
        job.cancelled = true;
        this.set(job, { ...run, cancelling: true });
        if (!run.started) this.cancelThere(job);
        return true;
      case "leave":
        this.leave();
        return true;
    }
  }

  /** A step of the setup there, as whatever signs in from here says it. */
  heard(event: FmEvent): void {
    const { job, run } = this;
    if (event.type !== "device_setup" || event.doing !== "add" || event.deviceId) return;
    if (!job || run?.at !== "working" || run.started || !isFor(event.address, job.address)) return;
    const next: SetUpWorking = { ...run, name: event.name ?? run.name };
    if (event.stage === "reaching") next.step = "sign-in";
    else if (event.stage === "setting-up") {
      next.step = event.copy?.state === "starting" ? "start" : "send";
      if (next.step === "send" && event.copy?.sent)
        next.sentMb = Math.max(1, Math.round(event.copy.sent / 1_000_000));
    }
    if (JSON.stringify(next) !== JSON.stringify(run)) this.set(job, next);
  }

  /** That kept first mate is shown or no longer kept: a run that ended with it has nothing left to say. */
  over(firstMate: string): void {
    if (this.run?.at === "ready" && this.run.firstMate === firstMate) this.leave();
  }

  /** Done with the run: one under way stops at its next step. */
  leave(): void {
    const { job, run } = this;
    if (!job) return;
    job.left = true;
    this.ending = job.step;
    if (run?.at === "working" && !run.started) this.cancelThere(job);
    this.job = null;
    this.run = null;
    this.host.changed(null);
  }

  /** Quitting: the run stops at its next step, waited for a moment. */
  async close(): Promise<void> {
    const sending = this.run?.at === "working" && !this.run.started;
    this.leave();
    if (!sending) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.ending,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, STOPS_WITHIN_MS);
      }),
    ]);
    clearTimeout(timer);
  }

  private start(address: string): boolean {
    if (this.run?.at === "working") return false;
    const engine = this.host.engine();
    if (!engine) return false;
    this.leave();
    const job: Job = {
      id: this.host.newId?.() ?? `set-up-${++this.count}`,
      address,
      engine,
      agreed: {},
      changed: false,
      cancelled: false,
      left: false,
      step: Promise.resolve(),
    };
    this.job = job;
    // The run left before it may still be ending its step at the same address.
    return this.goOn(job, undefined, this.ending);
  }

  private goOn(job: Job, password?: string, after?: Promise<void>): boolean {
    job.cancelled = false;
    this.set(job, {
      ...base(job),
      at: "working",
      step: password ? "sign-in" : "key",
      name: hostOf(job.address),
    });
    job.step = this.setUp(job, password, after);
    return true;
  }

  /** One request of the first five steps; each answer is the next step. */
  private async setUp(job: Job, password?: string, after?: Promise<void>): Promise<void> {
    if (after) await after;
    if (job.left) return;
    let answer: HomeAtAnswer;
    if (job.cancelled) answer = { refused: "cancelled", step: "key" };
    else
      try {
        answer = await job.engine.homeAt(job.address, {
          ...job.agreed,
          finds: true,
          ...(password ? { password } : {}),
        });
      } catch {
        answer = { refused: "failed", step: "key" };
      }
    if (job.left) return;
    if ("refused" in answer) {
      const { home, own, ...refused } = answer;
      const worksFor = home ? this.host.nameOfHome(home, own === true) : null;
      if (answer.changed) job.changed = true;
      this.set(job, {
        ...base(job),
        at: "stopped",
        step: answer.step,
        name: answer.name ?? hostOf(job.address),
        why: { of: "setup", refused: { ...refused, ...(worksFor ? { worksFor } : {}) } },
        changed: job.changed || HOME_STEPS.indexOf(answer.step) >= HOME_STEPS.indexOf("start"),
      });
      return;
    }
    if ("started" in answer) {
      // Cancel pressed while it started there: it keeps running, and Ask again still connects.
      if (job.cancelled) return this.stopAt(job, answer, { of: "running" });
      return this.connect(job, answer);
    }
    if (answer.asks === "confirm")
      this.set(job, { ...base(job), at: "key", asks: answer.address, line: answer.line });
    else if (answer.asks === "password")
      this.set(job, { ...base(job), at: "password", question: answer });
    else if (answer.asks === "account")
      this.set(job, { ...base(job), at: "account", name: answer.name });
    else this.set(job, { ...base(job), at: "runs", name: answer.name, there: answer.address });
  }

  /** Step 6: connects as Join by its address does, once the first mate there opens. */
  private async connect(job: Job, started: HomeAtStarted): Promise<void> {
    const now = this.host.now ?? Date.now;
    const wait =
      this.host.wait ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
    // A start that found no private address still tries: its words only say why a join failed.
    this.set(job, { ...base(job), at: "working", step: "connect", name: started.name, started });
    const until = now() + OPENS_WITHIN_MS;
    let reachesUntil: number | null = null;
    for (;;) {
      if (job.left) return;
      if (job.cancelled) return this.stopAt(job, started, { of: "running" });
      let answer: JoinAtAnswer;
      try {
        answer = await job.engine.ask(started.address);
      } catch {
        answer = { refused: "failed" };
      }
      if (job.left) return;
      if (job.cancelled) return this.stopAt(job, started, { of: "running" });
      if ("refused" in answer) {
        // One still opening holds its lock before its door answers, which reads as too old:
        // the copy sent there is this version.
        const opening =
          answer.refused === "not-open"
            ? started.waitsForLogin || now() < until
            : answer.refused === "too-old" && now() < until;
        if (opening) {
          await wait(ASK_EVERY_MS);
          continue;
        }
        return this.stopAt(
          job,
          started,
          answer.refused === "not-open" ? { of: "not-open" } : { of: "link", ...answer },
        );
      }
      // Its key line was said yes to before it started; any other question is not this setup's.
      if (answer.asks !== "join")
        return this.stopAt(job, started, { of: "link", refused: "failed" });
      reachesUntil ??= now() + REACHES_WITHIN_MS;
      let joined: Awaited<ReturnType<SetUpEngine["join"]>>;
      try {
        joined = await job.engine.join();
      } catch {
        joined = { ok: false, refused: "other" };
      }
      if (job.left) return;
      if (!joined.ok) {
        // Its door gives a link before its connection listens; an unused link's dial spends nothing.
        if (joined.refused === "unreachable" && now() < reachesUntil) {
          await wait(ASK_EVERY_MS);
          continue;
        }
        return this.stopAt(job, started, { of: "join", refused: joined.refused });
      }
      // Straight on: the window starts over as that computer's, whose first launch is the last step.
      if (!joined.firstMate) return this.leave();
      const ready = {
        ...base(job),
        at: "ready" as const,
        firstMate: joined.firstMate,
        name: started.name,
      };
      this.set(job, ready);
      if (!this.watched || !this.host.focused()) this.host.ready(ready);
      return;
    }
  }

  private stopAt(job: Job, started: HomeAtStarted, why: SetUpStop): void {
    this.set(job, {
      ...base(job),
      at: "stopped",
      step: "connect",
      name: started.name,
      why,
      changed: true,
      started,
    });
  }

  private cancelThere(job: Job): void {
    void Promise.resolve()
      .then(() => job.engine.cancelHomeAt(job.address))
      .catch(() => undefined);
  }

  private set(job: Job, run: SetUpRun): void {
    if (this.job !== job) return;
    this.run = run;
    this.host.changed(run);
  }
}

function base(job: Job): { id: string; address: string } {
  return { id: job.id, address: job.address };
}

/** The computer's own name until the look reads it: the host the address names. */
function hostOf(address: string): string {
  return computerOf(addressParts(address).address);
}

/** Whether a step at `said` is of the run at `asked`: the same address, or the account made there. */
function isFor(said: string, asked: string): boolean {
  if (said === asked) return true;
  const [a, b] = [addressParts(said), addressParts(asked)];
  return (
    a.port === b.port &&
    computerOf(a.address) === computerOf(b.address) &&
    a.address.startsWith(`${HOME_ACCOUNT}@`)
  );
}

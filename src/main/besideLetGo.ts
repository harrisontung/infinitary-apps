import { STOPPED_RUN_WAIT_MS } from "@core/helper/lock";
import type { JoinedRun } from "./besideRun";
import type { CommandStarter } from "./commandStarter";
import { type OwnedRun, sameRun } from "./runCommand";
import type { RunStatus } from "./runStatus";

/** How often the window reads whether the command still runs while it is out of reach. */
export const BESIDE_RUN_READ_MS = 1_000;

/**
 * How Start it here, over the window beside a command (./besideWindow.ts),
 * gets to a data folder no run holds (docs/run.md, "When the command stops"):
 * it stops the run that does not answer or lets the background job go, waits
 * until that run let the folder go, and says whether the folder is free.
 */
export class BesideLetGo {
  /**
   * `beside` holds the window's own options (`BesideOptions`). `opensHere` ends each way: whether
   * the folder is free, and whether the window starting here lets the job go.
   */
  constructor(
    private readonly beside: {
      status: () => Pick<RunStatus, "running" | "run" | "lastStop">;
      ownedRun?: (status: Pick<RunStatus, "running" | "run" | "lastStop">) => OwnedRun | null;
      starter?: Pick<CommandStarter, "stop">;
      stopCommand?: (only?: OwnedRun) => boolean;
      stopWaitMs?: number;
    },
    private readonly closed: () => boolean,
    private readonly opensHere: (free: boolean, letGoJob: boolean) => void,
  ) {}

  /**
   * Start it here over a command that does not answer: the command is
   * stopped first, asked to end itself by force through the starter this
   * window started it with where the notice is the window's own (it never
   * acts on a polite stop), otherwise asked to stop as Stop asks one, and
   * once it let the folder go the app starts again as this computer's own
   * first mate. The agent stays in place, so a later launch starts the
   * command again as before. A command that did not let the folder go in
   * time is never joined in its own place: the notice offers Start it here
   * again. Only the run its notice names is stopped, by its process and
   * start: another that holds the folder since, started by hand or again,
   * keeps going, and the app starting again joins it. Where that run was
   * stuck on a startup step (`startup`) and its force stop ended it, the
   * job's next run would stop on the same step and take the folder first, so
   * the window lets the job go as for a background start that did not last.
   */
  async stopUnanswered(
    target: OwnedRun | null,
    byWindow: boolean,
    startup: boolean,
  ): Promise<void> {
    const { starter, stopCommand } = this.beside;
    // Ended by force through its own agent's starter, whose job may start the run again: the window
    // starting here lets that job go once it holds the folder, and only where that stop ended the
    // run. One that was gone already, or a stop withdrawn, leaves the job as it is.
    let forced = false;
    if (target && starter && byWindow) {
      const ended = await starter.stop({ forget: false, force: target }).catch((error: unknown) => {
        console.warn(
          `[shell] could not stop the command that does not answer: ${(error as Error).message}`,
        );
        return undefined;
      });
      // A run gone on its own, with its stop never acted on, is not one this stop ended. A stop the
      // run claimed is waited for until it ended or was declined, its buttons away meanwhile.
      forced = ended === "ended";
    }
    // A stop asked through the folder is read by its run within a second: the app starts again
    // only once that run let the folder go, so it is never joined again in its own place.
    else if (target && stopCommand?.(target)) await this.released(target);
    if (this.closed()) return;
    if (forced && startup) {
      await this.leaveBackground(true);
      return;
    }
    // The run named still holds the folder, or the records cannot say it let it go: the window
    // never joins it again in place of starting here, and its notice offers Start it here again.
    this.opensHere(!target || this.letGo(this.beside.status(), target), forced);
  }

  /**
   * Start it here once the background start did not last: the job is let go
   * first, since its next start would take the folder this window is about to
   * open, and the app starts again as this computer's own first mate only once
   * the agent's run let the folder go. Which program holds the folder is
   * decided by its lock either way. A job that would not go, or one whose run
   * this window ended by force (`forced`), is let go again by the window
   * starting here, once it holds the folder.
   */
  async leaveBackground(forced = false): Promise<void> {
    const { starter, stopCommand, status, ownedRun } = this.beside;
    let kept = forced;
    await starter?.stop({ forget: false, run: null }).catch((error: unknown) => {
      kept = true;
      console.warn(`[shell] could not let the background job go: ${(error as Error).message}`);
    });
    // launchd answers before the run it stops has gone, and Task Scheduler stops none.
    // A run on its way out can have taken its note away and hold the lock still, which reads as
    // unknown: never as a folder let go.
    await this.readUntil((read) => read.running !== null);
    const now = status();
    const left = now.running === true ? (ownedRun?.(now) ?? null) : null;
    if (left && stopCommand?.(left)) {
      await this.released(left);
      // systemd forces a run out only after 20 s, and so may launchd: longer than one such wait.
      if (!this.letGo(status(), left)) await this.released(left);
    }
    if (this.closed()) return;
    const last = status();
    this.opensHere(left ? this.letGo(last, left) : last.running !== null, kept);
  }

  /** Whether `run` let the folder go, by a reading of the records that says so: another, or none, holds it. */
  private letGo(status: Pick<RunStatus, "running" | "run">, run: OwnedRun): boolean {
    return (
      status.running === false || (status.running === true && !sameRun(joinedRun(status), run))
    );
  }

  /** Waits, as long as a command waits for a stopped run, until `run` let the folder go. */
  private released(run: OwnedRun): Promise<void> {
    return this.readUntil((status) => this.letGo(status, run));
  }

  /** Reads the records until `done`, for as long as a command waits for a stopped run. */
  private async readUntil(
    done: (status: Pick<RunStatus, "running" | "run">) => boolean,
  ): Promise<void> {
    const waitMs = this.beside.stopWaitMs ?? STOPPED_RUN_WAIT_MS;
    const readings = Math.ceil(waitMs / BESIDE_RUN_READ_MS);
    for (let read = 0; read < readings && !this.closed(); read++) {
      if (done(this.beside.status())) return;
      await new Promise((resolve) => setTimeout(resolve, BESIDE_RUN_READ_MS));
    }
  }
}

/** The run that holds the folder now, as its note names it; null for none. */
export function joinedRun(status: Pick<RunStatus, "run">): JoinedRun | null {
  return status.run ? { pid: status.run.pid, startedAt: status.run.startedAt } : null;
}

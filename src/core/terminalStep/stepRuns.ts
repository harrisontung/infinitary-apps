import type { TerminalStepOpened, TerminalStepResult, TerminalStepRun } from "@shared/terminalStep";

/** Ended runs whose result waits for a first mate out of reach; the newest this many stay. */
const KEPT = 50;

type Kept = {
  opened: Promise<TerminalStepOpened>;
  end: Promise<TerminalStepResult>;
  over: boolean;
};

/**
 * The steps this computer opened in the person's own terminal for its first
 * mate (docs/required-actions.md, "Opening it"): a start answers once the
 * step's script started or nothing opened, and the end is asked apart, so a
 * lost link or a restart of the first mate loses neither.
 */
export class StepRuns {
  private readonly runs = new Map<string, Kept>();

  constructor(
    private readonly open: (
      run: TerminalStepRun,
      opened: () => void,
    ) => Promise<TerminalStepResult>,
  ) {}

  /** Opens `run`, once however often it is asked. */
  start(run: TerminalStepRun): Promise<TerminalStepOpened> {
    const asked = this.runs.get(run.runId);
    if (asked) return asked.opened;
    let opened: () => void = () => {};
    const mark = new Promise<TerminalStepOpened>((resolve) => {
      opened = () => resolve({ status: "opened" });
    });
    // Nothing says what became of a run whose opening failed; a start that answers nothing would
    // read as a lost link.
    const end = this.open(run, opened).catch(() => ({ status: "unknown" }) as const);
    const kept: Kept = { opened: Promise.race([mark, end]), end, over: false };
    this.runs.set(run.runId, kept);
    void end.then(() => {
      kept.over = true;
      this.forget();
    });
    return kept.opened;
  }

  /** How `run` ended, once it has; unknown for one never started here. */
  ended(runId: string): Promise<TerminalStepResult> {
    return this.runs.get(runId)?.end ?? Promise.resolve({ status: "unknown" });
  }

  private forget(): void {
    const over = [...this.runs].filter(([, run]) => run.over);
    for (const [id] of over.slice(0, Math.max(0, over.length - KEPT))) this.runs.delete(id);
  }
}

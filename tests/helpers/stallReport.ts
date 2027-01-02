import { execFileSync } from "node:child_process";
import { TestRunner } from "vitest";
import { HELPER_LET_GO_MS } from "../../src/core/helper/runOptions";
import { programsRunning } from "../../src/core/programThread";

const LINES_KEPT = 20;

/**
 * What a placed world still waits on, printed when its case failed and when
 * its computer's stop was cut. A case that stalls fails with no more than its
 * time limit's words, and the lines that say why go with the world: the
 * home's are read by nobody, and the computer's are deleted with its folder.
 */
export class StallReport {
  private readonly answering = new Map<
    Promise<unknown>,
    { channel: string; task: string; since: number }
  >();
  private closing: string | undefined;
  private readonly lines: string[] = [];

  /** Keeps a line the home or the computer logged. */
  said(who: "home" | "computer", line: string): void {
    this.lines.push(`  [${who}] ${line}`);
    if (this.lines.length > LINES_KEPT) this.lines.shift();
  }

  /** Follows an order until the computer answers or refuses it. */
  follow(channel: string, args: unknown, answered: Promise<unknown>): void {
    this.answering.set(answered, { channel, task: taskOf(args), since: performance.now() });
    const settle = () => this.answering.delete(answered);
    answered.then(settle, settle);
  }

  /** Lets the computer's conversations go, then waits for the orders it still answers. */
  async close(conversations: () => Promise<void>): Promise<void> {
    this.closing = "its conversations' close";
    await conversations();
    this.closing = "the orders it has not answered";
    await Promise.allSettled(this.answering.keys());
    this.closing = undefined;
  }

  /** Stops the computer's run. */
  async stop(run: { stop(): Promise<void> } | undefined): Promise<void> {
    if (TestRunner.getCurrentTest()?.result?.state === "fail")
      await this.print("the case failed", "nothing: it is not stopping yet");
    const began = performance.now();
    await run?.stop();
    // A timer may fire up to a millisecond early.
    if (performance.now() - began >= HELPER_LET_GO_MS - 1)
      await this.print("the computer's stop was cut", "nothing its conversations hold");
  }

  private async print(what: string, idle: string): Promise<void> {
    const now = performance.now();
    const orders = [...this.answering.values()].map(
      ({ channel, task, since }) =>
        `  ${channel} for ${task}, asked ${((now - since) / 1000).toFixed(1)} s ago`,
    );
    const report = [
      `[placed world] ${what}. The computer's stop waits on:`,
      `  ${this.closing ?? idle}`,
      "orders the computer has not answered:",
      ...(orders.length > 0 ? orders : ["  none"]),
      "programs still running:",
      ...(await programs()),
      "the last lines logged:",
      ...(this.lines.length > 0 ? this.lines : ["  none"]),
    ];
    process.stderr.write(`${report.join("\n")}\n`);
  }
}

function taskOf(args: unknown): string {
  const [asked] = Array.isArray(args) ? args : [];
  return String((asked as { task?: unknown } | undefined)?.task ?? "no task");
}

/** The programs' thread may be what is stuck, so it is asked with a limit. */
async function programs(): Promise<string[]> {
  const silent = Symbol("silent");
  let limit: NodeJS.Timeout | undefined;
  const pids = await Promise.race([
    programsRunning(),
    new Promise<typeof silent>((resolve) => {
      limit = setTimeout(resolve, 2_000, silent);
    }),
  ]).finally(() => clearTimeout(limit));
  if (pids === silent) return ["  unknown: their thread does not answer"];
  if (!pids) return ["  unknown: their thread ended"];
  if (pids.length === 0) return ["  none"];
  if (process.platform === "win32") return pids.map((pid) => `  ${pid}`);
  try {
    const shown = execFileSync("ps", ["-o", "pid=,etime=,args=", "-p", pids.join(",")], {
      encoding: "utf8",
    });
    return shown
      .trimEnd()
      .split("\n")
      .map((line) => `  ${line}`);
  } catch {
    return pids.map((pid) => `  ${pid}, gone before it was read`);
  }
}

import { ChildProcess } from "node:child_process";
import { writeFileSync } from "node:fs";
import { Session } from "node:inspector";

// Diagnostic only (a tmp branch): a sampling profile of the main thread from
// the first module the main entry loads, written when the journey asks, and
// every process start's own time on the main thread with its caller.
const out = process.env.INFINITARY_DIAG_PROFILE;
if (out) {
  const session = new Session();
  session.connect();
  const wallAtStart = Date.now();
  const monoAtStart = Number(process.hrtime.bigint() / 1000n);
  session.post("Profiler.enable");
  session.post("Profiler.setSamplingInterval", { interval: 250 });
  (globalThis as Record<string, unknown>).__infDiagStart = () =>
    new Promise<void>((resolve, reject) =>
      session.post("Profiler.start", (error) => (error ? reject(error) : resolve())),
    );
  const spawns: {
    atUs: number;
    ms: number;
    cpuMs: number;
    file: string;
    args: string[];
    stack: string;
  }[] = [];
  const original = ChildProcess.prototype.spawn;
  ChildProcess.prototype.spawn = function (
    this: ChildProcess,
    options: { file: string; args: string[] },
  ) {
    const atUs = Number(process.hrtime.bigint() / 1000n);
    const cpu = process.threadCpuUsage();
    try {
      return original.call(this, options as never);
    } finally {
      const used = process.threadCpuUsage(cpu);
      spawns.push({
        atUs,
        ms: (Number(process.hrtime.bigint() / 1000n) - atUs) / 1000,
        cpuMs: (used.user + used.system) / 1000,
        file: String(options.file).replace(/^.*\//, ""),
        args: (options.args ?? []).slice(1, 8).map(String),
        stack: (new Error().stack ?? "")
          .split("\n")
          .slice(3, 14)
          .map((line) => line.trim().replace(/^at /, "").replace(/\(.*\//, "("))
          .join(" <- "),
      });
    }
  } as typeof original;
  (globalThis as Record<string, unknown>).__infDiagSpawns = () => ({ monoAtStart, wallAtStart, spawns });
  (globalThis as Record<string, unknown>).__infDiagStop = () =>
    new Promise<string>((resolve, reject) => {
      session.post("Profiler.stop", (error, result) => {
        if (error) return reject(error);
        writeFileSync(
          out,
          JSON.stringify({
            wallAtStart,
            monoAtStart,
            spawns,
            profile: (result as { profile: unknown }).profile,
          }),
        );
        resolve(out);
      });
    });
}

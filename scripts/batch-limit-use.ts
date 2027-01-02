import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { repositoryPath } from "./shard-timings.ts";

type LimitUse = { usedMs: number; limitMs: number };
type Report = {
  testResults: {
    name: string;
    assertionResults: {
      fullName: string;
      status: string;
      meta?: { infinitaryLimitUse?: LimitUse };
    }[];
  }[];
};
type Batch = { run: string; reports: readonly Report[] };

export function recurringLimitUse(batches: readonly Batch[]) {
  const candidates = new Map<
    string,
    { file: string; test: string; readings: Map<string, LimitUse> }
  >();
  for (const { run, reports } of batches.slice(0, 3)) {
    for (const report of reports) {
      for (const result of report.testResults) {
        const file = repositoryPath(result.name);
        if (!file) continue;
        for (const { fullName: test, status, meta } of result.assertionResults) {
          const use = meta?.infinitaryLimitUse;
          if (status !== "passed" || !use || !(use.limitMs > 0)) continue;
          if (use.usedMs * 100 <= use.limitMs * 45) continue;
          const key = JSON.stringify([file, test]);
          const candidate = candidates.get(key) ?? { file, test, readings: new Map() };
          const kept = candidate.readings.get(run);
          if (!kept || use.usedMs / use.limitMs > kept.usedMs / kept.limitMs) {
            candidate.readings.set(run, use);
          }
          candidates.set(key, candidate);
        }
      }
    }
  }
  return [...candidates.entries()]
    .filter(([, { readings }]) => readings.size >= 2)
    .toSorted(([a], [b]) => (a < b ? -1 : 1))
    .map(([, { file, test, readings }]) => ({
      file,
      test,
      readings: [...readings].map(([run, use]) => ({ run, ...use })),
    }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const batches = new Map<string, Report[]>();
  const [runs, ...paths] = process.argv.slice(2);
  if (!runs) {
    console.error("usage: node scripts/batch-limit-use.ts <run-id,...> [<run-id>=<vitest-report.json>...]");
    process.exit(2);
  }
  for (const run of runs.split(",")) batches.set(run, []);
  for (const input of paths) {
    const split = input.indexOf("=");
    const run = input.slice(0, split);
    const reports = batches.get(run);
    if (!reports) throw new Error(`Timing report for unexpected batch ${run}`);
    reports.push(JSON.parse(readFileSync(input.slice(split + 1), "utf8")));
  }
  const tests = recurringLimitUse([...batches].map(([run, reports]) => ({ run, reports })));
  console.log(JSON.stringify({ batches: [...batches.keys()], tests }, null, 2));
}

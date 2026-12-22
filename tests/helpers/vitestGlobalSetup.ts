import { basename } from "node:path";
import type { TestProject } from "vitest/node";
import {
  type HeavyRunPlace,
  oneRunMostMib,
  PASSED_HOLD_ENV,
  passHold,
  takeHeavyRunPlace,
  thisRun,
  vitestRunNeeds,
} from "../../scripts/heavy-run-place";
import { closeChromiumTemp, openChromiumTemp } from "./browserChromiumTemp";
import { closeRun } from "./closedRun";
import { holdRunnerGitSettings } from "./runnerGitSettings";
import { leaveRunnerSession } from "./runnerSession";
import { closeRunTempRoot, leakReport, openRunTempRoot } from "./runTempRoot";

const OWNED = "INFINITARY_UNIT_TEMP_ROOT_OWNED";

/**
 * The browser layer's Chromium profile and artifacts (vitest.config.ts,
 * project "browser") belong to the runner, not a test. Their file-entry
 * exemption remains while this setup closes the provider before scanning
 * for programs, rather than waiting for Vitest's later browser shutdown.
 */
const BROWSER_ENTRIES = [/^playwright_chromiumdev_profile-/, /^playwright-artifacts-/];

/**
 * Every unit and integration test runs with TMPDIR pointed at one private
 * root (tests/helpers/runTempRoot.ts); the run fails if anything is still
 * in it at the end. None of them sees the session that started the run
 * (tests/helpers/runnerSession.ts), and their git none of the person's
 * signing (tests/helpers/runnerGitSettings.ts).
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  leaveRunnerSession();
  holdRunnerGitSettings();
  // Every project inherits this global setup; the first one to run owns the
  // root and the rest share it.
  if (process.env[OWNED]) return async () => undefined;
  const files = project.vitest.state.pathsSet.size;
  const previousHold = process.env.INFINITARY_LOAD_HOLD;
  const previousPassed = process.env[PASSED_HOLD_ENV];
  let runPlace: HeavyRunPlace = { close() {} };
  if (!project.vitest.config.watch && files > 0) {
    const rootMax = project.vitest.config.maxWorkers;
    const projectMax = Math.max(
      1,
      ...project.vitest.projects.map((p) => p.config.maxWorkers ?? rootMax ?? 1),
    );
    const configured =
      typeof rootMax === "number" && rootMax > 0 ? Math.min(rootMax, projectMax) : projectMax;
    const sized = vitestRunNeeds(files, configured, oneRunMostMib());
    // A direct `vitest run` waits as its own hold's program, started again once admitted, so the
    // runner and esbuild service it loaded its config with go while it waits (scripts/heavy-run-place.ts).
    // Without `process.execve` (Windows) they would stay beside the second run, so it keeps its place here.
    const direct = basename(process.argv[1] ?? "") === "vitest.mjs" && Boolean(process.execve);
    runPlace = await takeHeavyRunPlace("vitest", {
      needs: sized.needs,
      ...(direct ? { rerun: thisRun() } : {}),
    });
    if (runPlace.needs || runPlace.hold) {
      // `pnpm test` asked its own hold before Vitest counted the files (scripts/vitest-run.ts):
      // the workers stay within what that hold holds.
      const workers = Math.min(sized.workers, runPlace.needs?.processors ?? sized.workers);
      project.vitest.config.maxWorkers = Math.min(
        project.vitest.config.maxWorkers ?? workers,
        workers,
      );
      for (const p of project.vitest.projects) {
        p.config.maxWorkers = Math.min(p.config.maxWorkers ?? workers, workers);
      }
    }
    if (runPlace.hold) Object.assign(process.env, passHold(runPlace.hold));
  }
  // Set only once the place is taken: a run started again as its hold's program inherits this environment.
  process.env[OWNED] = "1";
  const run = await openRunTempRoot("unit");
  openChromiumTemp(run.root);
  // Every home, helper and child a test starts is closed to the network and to this computer's
  // own settings by one owner (tests/helpers/closedRun.ts).
  const reopen = closeRun({ dir: run.root });
  return async () => {
    delete process.env[OWNED];
    reopen();
    try {
      // Tests have finished, but Vitest normally closes its browser after
      // global teardown. Its Chromium also holds files outside its profile.
      // Ask the actual owner to close it before looking for leftovers: never
      // exempt arbitrary Chromium processes or all of the runner's children.
      await Promise.all(project.vitest.projects.map((p) => p.browser?.provider.close()));
      // What a Chromium process left in its own folder goes with its browser;
      // a program still holding a file there is still found below.
      closeChromiumTemp(run.root);
      const leaked = await closeRunTempRoot(run, 0, BROWSER_ENTRIES);
      const report = leakReport("unit", leaked);
      if (report) throw new Error(report);
    } catch (error) {
      // Vitest prints a teardown error but keeps the run's exit code.
      process.exitCode = 1;
      throw error;
    } finally {
      if (previousHold === undefined) delete process.env.INFINITARY_LOAD_HOLD;
      else process.env.INFINITARY_LOAD_HOLD = previousHold;
      if (previousPassed === undefined) delete process.env[PASSED_HOLD_ENV];
      else process.env[PASSED_HOLD_ENV] = previousPassed;
      runPlace.close();
    }
  };
}

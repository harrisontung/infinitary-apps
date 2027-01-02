import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../../src/core/workspace/git";
import { scratchDir } from "../helpers/scratchDirs";
import { startContributionForge } from "./contributionForge";
import { seedGitHubSignIn, seedRepo } from "./githubStub";
import { contributionGitHome } from "./homeFixtures";
import { launchApp } from "./launch";
import type { Scenario } from "./mockProvider";

/** @journey-area src/core/workspace/ */
/** One isolated contributor, a public-looking upstream and a real local fork, with no real sign-ins. */
export async function startContributionWorld(imported = false, scenarios: Scenario[] = []) {
  const root = scratchDir("infinitary-fork-journey-");
  const homeDir = scratchDir("infinitary-fork-home-");
  const userDataDir = scratchDir("infinitary-fork-app-");
  const seed = seedRepo(root);
  const upstreamDir = join(root, "upstream.git");
  const forkDir = join(root, "fork.git");
  await git(root, ["clone", "--bare", "--quiet", seed.repoDir, upstreamDir]);
  await git(root, ["clone", "--bare", "--quiet", seed.repoDir, forkDir]);
  // Upstream advanced after the fork: its older main must not become a contribution's base.
  writeFileSync(join(seed.repoDir, "README.md"), "Upstream progressed after the fork.\n");
  writeFileSync(join(seed.repoDir, "upstream.txt"), "This file belongs only to upstream.\n");
  await git(seed.repoDir, ["add", "README.md", "upstream.txt"]);
  await git(seed.repoDir, [
    "-c",
    "commit.gpgsign=false",
    "-c",
    "core.hooksPath=/dev/null",
    "commit",
    "--quiet",
    "-m",
    "docs: improve the upstream example",
  ]);
  await git(seed.repoDir, ["push", "--quiet", upstreamDir, "main"]);
  const forge = await startContributionForge();
  forge.diffOf(async (head) => {
    const base = await git(upstreamDir, ["rev-parse", "refs/heads/main"]);
    const mergeBase = await git(forkDir, ["merge-base", base, head]);
    const stats = await git(forkDir, ["diff", "--numstat", mergeBase, head]);
    const files = stats ? stats.split("\n") : [];
    return {
      target: base,
      files: files.length,
      added: files.reduce((total, row) => total + (Number(row.split("\t")[0]) || 0), 0),
      deleted: files.reduce((total, row) => total + (Number(row.split("\t")[1]) || 0), 0),
    };
  });
  if (imported) forge.setExistingFork();
  contributionGitHome(homeDir, [
    { origin: forge.upstream.clone_url, local: upstreamDir },
    { origin: forge.fork.clone_url, local: forkDir },
  ]);
  seedGitHubSignIn(userDataDir);
  const app = await launchApp({
    withMockProvider: true,
    scenarios,
    userDataDir,
    homeDir,
    env: { ...forge.env, GIT_CONFIG_GLOBAL: join(homeDir, ".gitconfig"), GIT_CONFIG_NOSYSTEM: "1" },
  });
  const repo = await app.page.evaluate(
    async ({ origin }) => {
      const { repo } = await window.infinitary.repos.setup({
        kind: "clone",
        origin,
        name: "sample-project",
      });
      // Its tasks start here. A cloned project starts on Automatic, which waits
      // for room the runner's live processor and memory readings show and looks
      // again only at the next one-minute sweep, past the journey's card wait.
      return window.infinitary.devices.runsOn(repo.id, null);
    },
    { origin: imported ? forge.fork.clone_url : forge.upstream.clone_url },
  );
  // Read the pushed fork branch's actual commit, not a synthetic successful head.
  forge.headOf((project, branch) => {
    const dir =
      project === forge.upstream.full_name
        ? upstreamDir
        : project === forge.fork.full_name
          ? forkDir
          : undefined;
    if (!dir) throw new Error(`Unexpected contribution project: ${project}`);
    return execFileSync("git", ["-C", dir, "rev-parse", `refs/heads/${branch}`], {
      encoding: "utf8",
    }).trim();
  });
  return {
    app,
    forge,
    repo,
    homeDir,
    userDataDir,
    upstreamDir,
    forkDir,
    close: async () => {
      await app.close();
      await forge.close();
    },
  };
}

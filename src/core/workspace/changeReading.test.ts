import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { commitWithoutParent } from "../../../tests/helpers/commitWithoutParent";
import { insertTask, setup } from "../../../tests/helpers/prCiHarness";
import { storyFixture } from "../../../tests/helpers/savedStory";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { contains, landedUnder } from "../batches/combine";
import { ownLanding } from "../batches/ownLanding";
import { verifiedStackReplay } from "../batches/stackReplay";
import { approvedChangeBase, stackedOnVersions } from "../orchestrator/baseFollow";
import { appPathsFor } from "../paths";
import { commitsLanded } from "../projectFiles/readFolder";
import { underSignal } from "../session/requestLimit";
import { nearestAncestor } from "./ancestry";
import { commitOf } from "./bundles";
import {
  isAncestor,
  readChangeReading,
  readFilesTree,
  resolveCommit,
  seededReviewBase,
} from "./changeReading";
import { git, unpushedPast } from "./git";
import { stackedBase } from "./stackedBase";
import { SEEDED_REF } from "./workspaceRefs";
import { WorkspaceService } from "./workspaceService";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const started = vi.hoisted(() => ({ gits: 0 }));
vi.mock("./gitProcess", async (importOriginal) => {
  const real = await importOriginal<typeof import("./gitProcess")>();
  return {
    ...real,
    runGitProcess: (...asked: Parameters<typeof real.runGitProcess>) => {
      started.gits += 1;
      return real.runGitProcess(...asked);
    },
  };
});

vi.setConfig({ testTimeout: 20_000 });

// INF-8988's approved part 1: with no batch version under it, the change
// reading measures from where the version meets a freshly fetched default
// branch, so main's commits newer than this folder's last fetch are never
// counted as the change's own.
it("reads a version built on a newer main than the folder last fetched as the same change", async () => {
  const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-change-reading-")));
  const origin = scratchDir("change-reading-origin-");
  await git(origin, ["init", "-q", "--bare", "-b", "main"]);
  const writer = scratchDir("change-reading-writer-");
  await git(writer, ["clone", "-q", origin, "."]);
  const commit = async (dir: string, files: Record<string, string>, title: string) => {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    await git(dir, ["add", "--all"]);
    await git(dir, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-q",
      "-m",
      title,
    ]);
    return git(dir, ["rev-parse", "HEAD"]);
  };
  const totals = "month,total\nNovember,47\n";
  await commit(writer, { "totals.csv": totals, "readme.md": "Exports\n" }, "chore: start");
  await git(writer, ["push", "-q", "origin", "main"]);

  const folder = scratchDir("change-reading-folder-");
  await git(folder, ["clone", "-q", origin, "."]);

  // The change, built on main as the folder last read it.
  await git(writer, ["switch", "-q", "-c", "inf/december"]);
  const december = { "totals.csv": `${totals}December,51\n` };
  const onOldMain = await commit(writer, december, "feat(export): add December");
  // main moves on far from the change, and the change is rebuilt on it.
  await git(writer, ["switch", "-q", "main"]);
  await commit(
    writer,
    { "readme.md": "Exports\n\nMonth totals as CSV.\n" },
    "docs: describe exports",
  );
  await git(writer, ["push", "-q", "origin", "main"]);
  await git(writer, ["switch", "-q", "-c", "inf/december-rebuilt"]);
  const onNewMain = await commit(writer, december, "feat(export): add December");
  await git(writer, ["push", "-q", "origin", "inf/december", "inf/december-rebuilt"]);
  // The folder holds both versions but has not read main since it moved.
  await git(folder, ["fetch", "-q", "origin", "inf/december", "inf/december-rebuilt"]);

  const old = await workspace.reviewChangeReading(folder, onOldMain);
  expect(old).toMatch(/^[0-9a-f]{64}$/);
  expect(await workspace.reviewChangeReading(folder, onNewMain)).toBe(old);
});

// INF-24312: a review start asked git about each of 131 recorded batch versions by itself, for the
// reading and again for the line count, and took 11 minutes on a busy computer.
it("starts about as many gits for a review's two readings among 131 recorded versions as for one", async () => {
  const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-change-reading-")));
  const repo = await workspace.ensureDefaultRepo();
  const main = await git(repo, ["rev-parse", "HEAD"]);
  // One commit for each version, each on its own, as separate batches leave them.
  const stream = Array.from({ length: 131 }, (_, version) =>
    [
      `commit refs/heads/batch-${version}`,
      "committer Test <test@localhost> 1700000000 +0000",
      `data ${`batch ${version}`.length}`,
      `batch ${version}`,
      `from ${main}`,
      `M 100644 inline batch-${version}.txt`,
      "data 6",
      "carry\n",
    ].join("\n"),
  );
  await git(repo, ["fast-import", "--quiet"], { input: `${stream.join("\n")}\n` });
  const versions = (
    await git(repo, ["for-each-ref", "--format=%(objectname)", "refs/heads/batch-*"])
  ).split("\n");
  expect(versions).toHaveLength(131);
  const under = versions[70] as string;
  await git(repo, ["switch", "-q", "-c", "inf/december", under]);
  writeFileSync(join(repo, "totals.csv"), "month,total\nDecember,51\n");
  await git(repo, ["add", "--all"]);
  await git(repo, ["commit", "-q", "-m", "feat(export): add December"]);
  const head = await git(repo, ["rev-parse", "HEAD"]);
  const read = async (bases: string[]) => {
    started.gits = 0;
    const reading = await workspace.reviewChangeReading(repo, head, undefined, bases);
    const lines = await workspace.changeLines(repo, head, undefined, undefined, bases);
    return { reading, lines, gits: started.gits };
  };

  const one = await read([under]);
  expect(one.reading).toMatch(/^[0-9a-f]{64}$/);
  expect(one.lines).toEqual({ base: under, added: 2, deleted: 0 });
  // Read from the default branch the version's own file would count too, so the base shows in the reading.
  expect((await read([])).reading).not.toBe(one.reading);

  // Another computer built this one, so its commit is not in this clone.
  const missing = "9d41c7e2b80f5a6634de1f0b7c25a98e3f6012bd";
  const many = await read([missing, ...versions]);
  expect(many).toEqual({ ...one, gits: expect.any(Number) });
  expect(many.gits).toBeLessThanOrEqual(one.gits + 4);

  // A clone that lost one version's history still answers for the others, without asking each.
  const damaged = await read([commitWithoutParent(repo, missing), missing, ...versions]);
  expect(damaged).toEqual({ ...one, gits: expect.any(Number) });
  expect(damaged.gits).toBeLessThan(one.gits + 50);
}, 30_000);

// INF-24312: the shared project folder is a partial clone that lost commits, and git asks the remote
// for a missing one it is given by name in the middle of a read, for minutes where it is slow.
it.each([
  { remote: "lacks the lost commit", has: false, reached: true },
  { remote: "cannot be reached", has: true, reached: false },
  { remote: "still has the lost commit", has: true, reached: true },
  { remote: "is never asked", has: true, reached: true, never: true },
])(
  "keeps the other versions' answer in a partial clone whose remote $remote",
  async (at) => {
    const origin = scratchDir("lost-history-origin-");
    await git(origin, ["init", "-q", "-b", "main"]);
    await git(origin, ["config", "uploadpack.allowFilter", "true"]);
    await git(origin, ["config", "uploadpack.allowAnySHA1InWant", "true"]);
    const by = ["-c", "user.name=Test", "-c", "user.email=test@localhost"];
    await git(origin, [...by, "commit", "-q", "--allow-empty", "-m", "chore: start"]);
    const main = await git(origin, ["rev-parse", "main"]);
    const add = async (dir: string, parent: string, title: string) =>
      git(dir, [...by, "commit-tree", `${main}^{tree}`, "-p", parent, "-m", title]);
    const versions = await Promise.all(
      Array.from({ length: 12 }, (_, version) => add(origin, main, `batch ${version}`)),
    );
    const under = versions[7] as string;
    for (const [index, version] of versions.entries())
      await git(origin, ["branch", `batch-${index}`, version]);
    const clone = scratchDir("lost-history-clone-");
    await git(clone, ["clone", "-q", "--filter=blob:none", `file://${origin}`, "."]);
    const head = await add(clone, under, "feat(export): add December");
    // Made after the clone, so the clone has the version and not the commit under it.
    const lost = at.has
      ? await add(origin, main, "batch the clone lost")
      : "9d41c7e2b80f5a6634de1f0b7c25a98e3f6012bd";
    const damaged = commitWithoutParent(clone, lost);
    if (!at.reached) await git(clone, ["remote", "set-url", "origin", `file://${origin}-gone`]);

    const log = join(scratchDir("lost-history-trace-"), "trace.json");
    vi.stubEnv("GIT_TRACE2_EVENT", log);
    if (at.never) vi.stubEnv("GIT_NO_LAZY_FETCH", "1");
    try {
      expect(await nearestAncestor(clone, head, [damaged, lost, ...versions])).toBe(under);
    } finally {
      vi.unstubAllEnvs();
    }
    // Each download is a `git fetch` git starts itself: no read here starts one.
    const downloads = readFileSync(log, "utf8")
      .split("\n")
      .filter((line) => line.includes('"event":"child_start"') && line.includes('"fetch"'));
    expect(downloads).toEqual([]);
  },
  15_000,
);

/**
 * A project cloned with git's `filter`, as the home keeps one, beside a clone
 * on another computer: `pushed` is a change the folder fetched, `unpushed`
 * one only the other computer holds. Every ask the folder makes of origin
 * adds a line to `asked`, then runs `first`. `attributes` is the project's
 * own `.gitattributes`.
 */
async function partialClone(filter: string, first = "", attributes?: string) {
  const root = scratchDir("change-reading-partial-");
  const [origin, there, folder, asked] = ["origin", "there", "folder", "asked"].map((name) =>
    join(root, name),
  ) as [string, string, string, string];
  await git(root, ["init", "-q", "--bare", "-b", "main", origin]);
  for (const allowed of ["uploadpack.allowFilter", "uploadpack.allowAnySHA1InWant"])
    await git(origin, ["config", allowed, "true"]);
  await git(root, ["clone", "-q", origin, there]);
  const commit = async (text: string) => {
    writeFileSync(join(there, "totals.csv"), text);
    await git(there, ["add", "--all"]);
    await git(there, [
      ...["-c", "user.name=Test", "-c", "user.email=test@example.com"],
      ...["commit", "-q", "-m", "feat(export): add a month"],
    ]);
    return git(there, ["rev-parse", "HEAD"]);
  };
  if (attributes) writeFileSync(join(there, ".gitattributes"), attributes);
  const main = await commit("November,47\n");
  await git(there, ["push", "-q", "origin", "HEAD:main"]);
  const pushed = await commit("November,47\nDecember,51\n");
  await git(there, ["push", "-q", "origin", "HEAD:inf/december"]);
  const unpushed = await commit("November,47\nDecember,52\n");
  await git(root, [
    "clone",
    "-q",
    "--no-checkout",
    `--filter=${filter}`,
    `file://${origin}`,
    folder,
  ]);
  const stand = join(root, "upload-pack");
  writeFileSync(stand, `#!/bin/sh\necho $$ >> '${asked}'\n${first}\nexec git-upload-pack "$@"\n`, {
    mode: 0o755,
  });
  await git(folder, ["config", "remote.origin.uploadpack", stand]);
  return { there, folder, asked, main, pushed, unpushed };
}

// A partial clone asks its remote for a commit it lacks, then reads through
// every pack: the home's lookups of another computer's unpushed version ran
// for 22 to 29 minutes (INF-25231), and a review's for over 70 (INF-25269).
it("answers from disk for a version a partial clone lacks", async () => {
  const { there, folder, asked, main, pushed, unpushed } = await partialClone("blob:none");
  const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-change-reading-")));
  await git(folder, ["update-ref", SEEDED_REF, main]);
  // The task runs on another computer: its story is measured before its branch is brought here.
  const { forge, repos, service, tasks } = setup();
  forge.change = null;
  const { repo } = await repos.setup({ kind: "adopt", path: folder });
  insertTask(tasks, {
    ...{ repoId: repo.id, repoDir: folder, deviceId: "laptop" },
    shape: { kind: "fix", into: "main" },
  });
  const record = tasks.list()[0];
  if (!record) throw new Error("the task is seeded");

  expect({
    tree: await readFilesTree(folder, unpushed),
    reading: await readChangeReading(folder, unpushed),
    commit: await resolveCommit(folder, unpushed),
    bundled: await commitOf(folder, unpushed),
    holds: await isAncestor(folder, main, unpushed),
    nearest: await nearestAncestor(folder, pushed, [unpushed, main]),
    seeded: await seededReviewBase(folder, unpushed),
    past: await unpushedPast(folder, unpushed, pushed),
    under: await workspace.commitsUnder(folder, unpushed),
    stacked: await stackedBase(folder, {
      head: pushed,
      main: "refs/remotes/origin/main",
      fork: main,
      versions: [{ head: unpushed }],
    }),
    contained: await contains(folder, pushed, unpushed),
    landing: await ownLanding(folder, unpushed, "feat(export): add a month", main),
    landedUnder: await landedUnder(folder, pushed, unpushed, main),
    // A review's brief asks this of the commit the other computer counted the change from.
    onReviewBase: await workspace.onReviewBase(folder, unpushed),
    replayed: await verifiedStackReplay(
      folder,
      pushed,
      { original: { head: unpushed, base: main }, steps: [{ head: pushed, base: main }] },
      main,
    ),
    story: await service.publication.prepareStory(record.id, {
      ...storyFixture(),
      baseMeasured: true,
      base: main,
      head: unpushed,
    }),
    // A repair is measured from the version it was approved at, which may be elsewhere.
    stackedOn: await stackedOnVersions(tasks, record, folder, unpushed, main),
    approvedBase: await approvedChangeBase(folder, unpushed, main).catch(() => undefined),
    landed: [
      await commitsLanded(folder, unpushed),
      await commitsLanded(folder, unpushed, main),
      await commitsLanded(folder, pushed, main, unpushed),
    ],
  }).toEqual({
    tree: null,
    reading: null,
    commit: null,
    bundled: null,
    holds: false,
    nearest: main,
    seeded: undefined,
    past: undefined,
    under: [],
    stacked: main,
    contained: false,
    landing: undefined,
    landedUnder: false,
    onReviewBase: false,
    replayed: false,
    story: { said: expect.stringContaining("The code changed.") },
    stackedOn: [],
    approvedBase: undefined,
    landed: [undefined, undefined, [pushed]],
  });
  expect(existsSync(asked)).toBe(false);

  // A version it holds reads as in a full clone, its files still fetched as they are needed.
  expect(await workspace.onReviewBase(folder, main)).toBe(true);
  expect(await readFilesTree(folder, pushed)).toBe(await readFilesTree(there, pushed));
  expect(await readChangeReading(folder, pushed)).toBe(await readChangeReading(there, pushed));
  expect(existsSync(asked)).toBe(true);
});

it("reads a held version's files id from a clone that leaves out folders too", async () => {
  const { there, folder, asked, pushed } = await partialClone("tree:0");
  expect(await readFilesTree(folder, pushed)).toBe(await readFilesTree(there, pushed));
  expect(existsSync(asked)).toBe(false);
});

it.each([
  { fetching: "its files" },
  // Which files to leave out is read first, from the project's own attributes.
  { fetching: "its project's attributes", attributes: "*.lock linguist-generated\n" },
])(
  "stops a version's read while it fetches $fetching, once the home gives up on the request",
  async ({ attributes }) => {
    const { folder, asked, pushed } = await partialClone("blob:none", "exec sleep 60", attributes);
    const request = new AbortController();
    const read = underSignal(request.signal, () => readChangeReading(folder, pushed));
    const gaveUp = expect(read).rejects.toThrow("the home gave up");
    const remote = await vi.waitFor(
      () => {
        const line = readFileSync(asked, "utf8");
        expect(line).toMatch(/^\d+\n$/);
        return Number(line);
      },
      { timeout: 10_000 },
    );
    request.abort(new Error("the home gave up"));
    await gaveUp;
    await vi.waitFor(() => expect(() => process.kill(remote, 0)).toThrow("ESRCH"), {
      timeout: 5_000,
    });
  },
);

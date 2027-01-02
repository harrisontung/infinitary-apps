import { describe, expect, it } from "vitest";
import { CONTRIBUTION_DIFF } from "../../../../../tests/helpers/contributionDiff";
import { stub } from "../../../../../tests/helpers/githubForgeStub";

const pull = {
  number: 50,
  html_url: "https://github.com/infinitary-labs/infinitary-apps/pull/50",
  state: "open",
  head: { sha: CONTRIBUTION_DIFF.head },
  base: { ref: "main", sha: CONTRIBUTION_DIFF.target, repo: { id: 6729 } },
  additions: CONTRIBUTION_DIFF.added,
  deletions: CONTRIBUTION_DIFF.deleted,
  changed_files: CONTRIBUTION_DIFF.files,
};

describe("the approved contribution count uses the existing numbered GitHub read", () => {
  it("normalizes the historical line and file totals with the target tip in one request", async () => {
    const { forge, seen } = await stub({
      "GET /repos/octo/meter/pulls/50": () => ({ json: pull }),
    });
    const reading = await forge.pull(50);
    expect(reading).toMatchObject({
      headSha: CONTRIBUTION_DIFF.head,
      base: "main",
      baseRepoId: 6729,
      diff: {
        target: CONTRIBUTION_DIFF.target,
        added: CONTRIBUTION_DIFF.added,
        deleted: CONTRIBUTION_DIFF.deleted,
        files: CONTRIBUTION_DIFF.files,
      },
    });
    expect(seen.map(({ method, url }) => [method, url])).toEqual([
      ["GET", "/repos/octo/meter/pulls/50"],
    ]);
  });

  it.each([
    { additions: undefined },
    { deletions: undefined },
    { changed_files: undefined },
    { base: { ref: "main" } },
    { additions: -1 },
    { changed_files: 1.5 },
  ])("leaves incomplete or invalid upstream figures absent: %j", async (missing) => {
    const { forge, seen } = await stub({
      "GET /repos/octo/meter/pulls/50": () => ({ json: { ...pull, ...missing } }),
    });
    expect((await forge.pull(50)).diff).toBeUndefined();
    expect(seen).toHaveLength(1);
  });
});

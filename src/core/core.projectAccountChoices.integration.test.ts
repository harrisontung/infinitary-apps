import { expect, test, vi } from "vitest";
import { seedAccountRegistry, seedAccountRoot } from "../../tests/e2e/accountFixtures";
import { fakeHost, startCore } from "../../tests/helpers/bootedCore";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { catalogRefreshesSettled } from "./pi/modelRuntime";

vi.mock("./utilityQos", async (importOriginal) =>
  (await import("../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

test("INF-8793: only opted-in limited accounts gain access to the newly created project", async () => {
  const home = scratchDir("infinitary-project-account-choices-");
  seedAccountRoot(home);
  const identities = [
    ["acct_studio", "Studio"],
    ["acct_client", "Client"],
    ["acct_personal", "Personal"],
  ] as const;
  const accounts = identities.map(([id]) => id);
  const [[a], [b], [unrestricted]] = identities;
  seedAccountRegistry(
    home,
    identities.map(([id, label], index) => ({
      id,
      providerId: "anthropic-claude",
      kind: "subscription_oauth",
      label,
      enabled: true,
      createdAt: index + 1,
    })),
  );
  vi.stubEnv("HOME", home);
  vi.stubEnv("CFFIXED_USER_HOME", home);
  vi.stubEnv("INFINITARY_CLAUDE_CLI", "/nonexistent-test-claude");
  vi.stubEnv("PI_OFFLINE", "1");
  const core = await startCore(fakeHost(home).host);
  try {
    const add = async (name: string, choices: (typeof accounts)[number][] = []) => {
      const result = await core.dispatch("inf:repos:setup", [
        { kind: "init", name },
        choices.map((accountId) => ({ accountId })),
      ]);
      const project = core.services.repos.projectOf(result.repo.id);
      if (!project) throw new Error("Missing project");
      return { result, project };
    };
    const { project: studioProject, result: studioSetup } = await add("studio-site");
    const studio = studioProject.id;
    const client = (await add("client-site")).project.id;
    await core.dispatch("inf:accounts:use-on", [a, [studio]]);
    await core.dispatch("inf:accounts:use-on", [b, [client]]);
    const listed = async (id: string) =>
      (await core.dispatch("inf:accounts:list", [])).find((row) => row.id === id)?.useOn;
    const expectedA = [studio];
    const expectedB = [client];
    for (const [name, allowA, allowB] of [
      ["launch-page", false, false],
      ["studio-press-kit", true, false],
      ["client-press-kit", false, true],
      ["shared-press-kit", true, true],
    ] as const) {
      const { project, result } = await add(name, [
        ...(allowA ? [a] : []),
        ...(allowB ? [b] : []),
        unrestricted,
      ]);
      expect(result.created).toBe(true);
      expect(result.accountAccessFailed).toBeUndefined();
      if (allowA) expectedA.push(project.id);
      if (allowB) expectedB.push(project.id);
      expect(await listed(a)).toEqual(expectedA);
      expect(await listed(b)).toEqual(expectedB);
      expect(await listed(unrestricted)).toBeUndefined();
    }
    const existing = await core.dispatch("inf:repos:setup", [
      { kind: "adopt", path: studioSetup.repo.path },
      [{ accountId: b }],
    ]);
    expect(existing.created).toBe(false);
    expect(await listed(a)).toEqual(expectedA);
    expect(await listed(b)).toEqual(expectedB);
  } finally {
    await core.dispose();
    await core.services.workspace.poolSettled();
    await core.services.workspace.deletionsSettled();
    await catalogRefreshesSettled();
    vi.unstubAllEnvs();
  }
}, 60_000);

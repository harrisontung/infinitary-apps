import type { FullConfig } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readStandIns } from "../../src/core/standIns";
import globalSetup from "../e2e/globalSetup";
import { hermeticEnv } from "../e2e/launch";
import { CLOSED_ORIGIN, CLOSED_STAND_INS, closedRunEnv, closeRun } from "./closedRun";
import { scratchDir } from "./scratchDirs";

vi.mock("../../scripts/heavy-run-place", () => ({
  takeHeavyRunPlace: async () => ({ close: () => {} }),
}));
vi.mock("../e2e/micPreflight", () => ({ checkMicrophone: async () => {} }));
vi.mock("./runTempRoot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./runTempRoot")>()),
  openRunTempRoot: async () => ({ root: scratchDir("infinitary-closed-run-root-") }),
}));

/**
 * INF-16544: one owner closes every run, so a stand-in the app reads cannot
 * be closed in the launcher and open in a journey worker (the starters list
 * and administrator policy a worker read for real) or in a unit run.
 */

const where = { dir: scratchDir("infinitary-closed-run-") };

describe("the closed stand-ins", () => {
  const read = readStandIns(false, closedRunEnv(where, {}));
  const settled = Object.entries(CLOSED_STAND_INS);

  it.each(settled.filter(([, closed]) => "env" in closed).map(([key]) => key))(
    "gives %s a value the app reads as closed",
    (key) => {
      const value = read[key as keyof typeof read];
      expect(value).toBeDefined();
      const urls = (key === "quotaEndpoints" ? Object.values(value as object) : [value]).filter(
        (entry): entry is string => typeof entry === "string",
      );
      for (const url of urls.filter((entry) => /^(https?|wss?):/.test(entry))) {
        expect(new URL(url).host).toBe("127.0.0.1:9");
      }
      if (key === "quotaEndpoints") expect(Object.keys(value as object)).toHaveLength(6);
    },
  );

  it.each(settled.filter(([, closed]) => "open" in closed).map(([key]) => key))(
    "leaves %s unread, since it names a reason and no reach",
    (key) => {
      const value = read[key as keyof typeof read];
      expect(key === "joinsFromAnotherMac" ? value === false : value === undefined).toBe(true);
    },
  );
});

describe("one owner for every run", () => {
  it("closes an environment and gives it back as it was", () => {
    const env: NodeJS.ProcessEnv = { INFINITARY_STARTERS_URL: "http://127.0.0.1:41000/own.json" };
    const reopen = closeRun(where, env);

    expect(env.INFINITARY_STARTERS_URL).toBe("http://127.0.0.1:41000/own.json");
    expect(env.INFINITARY_MANAGED_POLICY_DIR).toBe(`${where.dir}/no-managed-policy`);
    expect(env.INFINITARY_PUSH_RELAY_URL).toBe(`${CLOSED_ORIGIN}/v1/push`);

    reopen();

    expect(env).toEqual({ INFINITARY_STARTERS_URL: "http://127.0.0.1:41000/own.json" });
  });

  it("launches an app in the settings the owner closes", () => {
    const dir = scratchDir("infinitary-closed-run-launch-");
    const launched = hermeticEnv({ userDataDir: dir, homeDir: dir, loopbackPort: "40123" });
    const owned = closedRunEnv({ dir }, {});

    const differing = Object.keys(owned).filter(
      (name) => name !== "INFINITARY_DNS_SD" && launched[name] !== owned[name],
    );
    expect(differing).toEqual([]);
  });

  describe("a journey worker", () => {
    const before = { ...process.env };
    let teardown: () => Promise<void>;
    beforeAll(async () => {
      for (const name of Object.keys(closedRunEnv(where, {}))) delete process.env[name];
      teardown = await globalSetup({
        configFile: `${scratchDir("infinitary-closed-run-config-")}/playwright.config.ts`,
        workers: 1,
      } as FullConfig);
    });
    afterAll(async () => {
      await teardown();
      for (const name of Object.keys(process.env)) if (!(name in before)) delete process.env[name];
      Object.assign(process.env, before);
    });

    it("reads no real starters list, no administrator's policy and no crew slice", () => {
      const { startersUrl, policyDir, isolatedResources } = readStandIns(false, process.env);

      expect(startersUrl).toBe(`${CLOSED_ORIGIN}/infinitary-starters.json`);
      expect(policyDir).toMatch(/no-managed-policy$/);
      expect(isolatedResources).toBe(true);
    });
  });
});

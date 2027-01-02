import { afterEach, expect, it, vi } from "vitest";
import { fakeHost, startCore } from "../../tests/helpers/bootedCore";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import type { Core } from "./index";
import { catalogRefreshesSettled } from "./pi/modelRuntime";

// Boots the whole core once, on the same budget as the other whole-core boots.
vi.setConfig({ testTimeout: 60_000 });

let core: Core | undefined;

afterEach(async () => {
  await core?.dispose();
  await catalogRefreshesSettled();
  core = undefined;
  vi.unstubAllEnvs();
});

// INF-14374's approved plan, part name-home-elsewhere: the captain's laptop
// showed the first mate's Mac mini as "This computer" in the computers
// readings. Every window draws the same readings, so the first mate's own
// computer goes by its name there, and its id stays null.
it("labels the first mate's own computer in the computers readings by its name", async () => {
  vi.stubEnv("PI_OFFLINE", "1");
  vi.stubEnv("INFINITARY_DEVICE_NAME", "Mac mini");
  core = await startCore(fakeHost(scratchDir("infinitary-readings-name-")).host);
  core.services.ticker.stop();
  const view = await core.dispatch("inf:computers:resources", []);
  expect(view.computers.map(({ computerId, label }) => ({ computerId, label }))).toEqual([
    { computerId: null, label: "Mac mini" },
  ]);
});

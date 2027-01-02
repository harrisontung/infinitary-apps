import { defineConfig } from "@playwright/test";

/**
 * The container journey (docs/worker-environments.md, "The container
 * journey"): a crewmate's work in a container of a real runtime, named by
 * INFINITARY_CONTAINER_RUNTIME. worker-environments.yml runs it; the journey
 * suite (playwright.config.ts) never does, since its machines have none.
 */
export default defineConfig({
  testDir: "tests/containers",
  tsconfig: "./tsconfig.node.json",
  timeout: 60_000,
  // As the journey suite's: a choice pressed on a card waits 4 seconds with Undo before it is sent
  // (primitives/predicted-changes.md), and Playwright's own 5 seconds would leave it one.
  expect: { timeout: 10_000 },
  workers: 1,
  reporter: [["list"]],
  outputDir: "test-results/containers",
  use: { trace: "retain-on-failure" },
});

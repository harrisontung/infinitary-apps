import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { startComputerUse } from "./homeComputerUse";

vi.mock("../platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform")>()),
  hostPlatform: () => "darwin",
}));
const processes = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }));
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...processes,
}));

it("gives no task the command as the home starts it, and makes no folder and no process", async () => {
  const dir = join(scratchDir("inf-computer-home-"), "computer-use");
  const started = startComputerUse({
    dir,
    policyOff: () => false,
    onPolicy: () => undefined,
    open: () => true,
    sandboxed: () => false,
    pictures: () => join(dir, "pictures"),
  });
  await started?.owner.tend();
  expect(started?.owner.forTask("a")).toBeUndefined();
  // A command that reached the owner some other way is refused there too.
  const asked = await started?.owner.run("a", "computer.open", { app: "Notes", reason: "a look" });
  expect(asked).toMatchObject({ refused: "refused", text: expect.stringContaining("not on") });
  await started?.close();
  expect(existsSync(dir)).toBe(false);
  expect(processes.spawn).not.toHaveBeenCalled();
  expect(processes.execFile).not.toHaveBeenCalled();
});

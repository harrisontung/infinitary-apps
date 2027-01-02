import { describe, expect, test, vi } from "vitest";
import { antigravityAllowanceReader } from "./accounts";

/**
 * Intent: issue 855 - a work computer reads the Antigravity allowance on its
 * own start and five-minute timer, as it reads Claude's and Codex's, and a
 * sign-in or a press reads at once.
 */
function world() {
  const scheduled = vi.fn();
  const press = vi.fn(async () => true);
  const checkOffers = vi.fn(async () => undefined);
  const readAllowance = vi.fn(async () => null);
  return {
    scheduled,
    press,
    checkOffers,
    readAllowance,
    read: antigravityAllowanceReader({ scheduled, press, checkOffers }, readAllowance),
  };
}

describe("a work computer's Antigravity allowance read", () => {
  test.each(["startup", "interval"])(
    "asks the schedule's read on %s, with no press",
    async (reason) => {
      const { read, scheduled, press, readAllowance } = world();
      await read(reason);
      expect(scheduled).toHaveBeenCalledTimes(1);
      expect(press).not.toHaveBeenCalled();
      expect(readAllowance).toHaveBeenCalledWith(reason);
    },
  );

  test.each(["sign-in", "demand"])(
    "presses on %s and leaves the schedule alone",
    async (reason) => {
      const { read, scheduled, press } = world();
      await read(reason);
      expect(press).toHaveBeenCalledTimes(1);
      expect(scheduled).not.toHaveBeenCalled();
    },
  );

  test("does nothing of its own for a reading pushed by a turn", async () => {
    const { read, scheduled, press, checkOffers, readAllowance } = world();
    await read("pushed");
    expect(checkOffers).not.toHaveBeenCalled();
    expect(scheduled).not.toHaveBeenCalled();
    expect(press).not.toHaveBeenCalled();
    expect(readAllowance).toHaveBeenCalledWith("pushed");
  });
});

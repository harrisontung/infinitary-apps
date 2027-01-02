import { CONTRACT_CHANGES } from "@core/connection/contractChanges";
import { OWN_FIRST_MATE } from "@shared/firstMates";
import { describe, expect, it, vi } from "vitest";
import { besideShell, commandRun, JOINED } from "../../tests/helpers/besideShell";
import { otherMac, stopEachTest } from "../../tests/helpers/shellStandIns";
import { viewShell as shell } from "../../tests/helpers/viewShell";

/**
 * A first mate set up on another computer, through the shell that holds the
 * run (docs/first-launch.md, "From a window that shows a first mate"): what
 * signs in from here answers as each test says, and the join is a real one
 * with another Mac's pairing. The run's own order is setUpRun.test.ts's.
 */

stopEachTest();

const AT = "kun@studio";
const STARTED = {
  started: true,
  address: AT,
  name: "studio",
  lingerOff: false,
  waitsForLogin: false,
  private: true,
};

/** A window on its own first mate, whose own SSH sets one up and is given that one's link. */
async function ownWindow(untouched: boolean, there?: Awaited<ReturnType<typeof otherMac>>) {
  const studio = there ?? (await otherMac());
  const link = await studio.link("mac");
  const air = shell();
  air.own.dispatch.mockImplementation(async (channel) =>
    channel === "inf:app:first-run"
      ? { gateOpen: untouched, firstTurnAt: null, untouched }
      : { ownCore: channel },
  );
  Object.assign(air.own.core.services, {
    remoteLogin: {
      homeAt: vi.fn(async () => STARTED),
      cancelHomeAt: vi.fn(),
      linkAt: vi.fn(async () => ({ link, host: "127.0.0.1" })),
    },
  });
  await air.shell.start();
  expect(air.shell.setUps.ask({ do: "start", address: AT })).toBe(true);
  return air;
}

describe("a first mate set up on another computer from this window", () => {
  it("goes straight on to it where nothing was done here yet", async () => {
    const air = await ownWindow(true);
    await expect.poll(() => air.shell.thisMac().role).toBe("view");
    expect(air.shell.setUps.current()).toBeNull();
    expect(air.shell.firstMatesView().rows).toHaveLength(1);
  });

  it("keeps it unshown beside a first mate that was used", async () => {
    const air = await ownWindow(false);
    await expect.poll(() => air.shell.setUps.current()?.at).toBe("ready");
    expect(air.shell.firstMatesView()).toMatchObject({ shown: OWN_FIRST_MATE });
    expect(air.shell.firstMatesView().rows).toHaveLength(2);
    expect(air.shell.thisMac().role).toBe("home");
  });

  it("reads again whether it waits for a subscription once it was shown and left", async () => {
    const studio = await otherMac();
    studio.stage.firstRun = { gateOpen: true, firstTurnAt: null, untouched: true };
    const air = await ownWindow(false, studio);
    await expect.poll(() => air.shell.setUps.current()?.at).toBe("ready");
    const row = () => air.shell.firstMatesView().rows.find(({ own }) => !own);
    await expect.poll(() => row()?.needsSubscription).toBe(true);
    await air.shell.show(row()?.id ?? "");
    await air.until(() => air.shell.firstMatesView().shown === row()?.id);
    await air.shell.show(OWN_FIRST_MATE);
    await air.until(() => air.shell.firstMatesView().shown === OWN_FIRST_MATE);
    // Shown and not signed in, it still waits.
    await air.shell.readFirstMates();
    await expect.poll(() => row()?.needsSubscription).toBe(true);
    await air.shell.show(row()?.id ?? "");
    await air.until(() => air.shell.firstMatesView().shown === row()?.id);
    studio.stage.firstRun = { gateOpen: false, firstTurnAt: 1, untouched: false };
    await air.shell.show(OWN_FIRST_MATE);
    await air.until(() => air.shell.firstMatesView().shown === OWN_FIRST_MATE);
    expect(row()?.needsSubscription).toBeUndefined();
    await air.shell.readFirstMates();
    await new Promise((done) => setTimeout(done, 50));
    expect(row()).toMatchObject({ reach: "answers" });
    expect(row()?.needsSubscription).toBeUndefined();
  });

  it("asks the command's first mate for it beside a command, which keeps running", async () => {
    const studio = await otherMac();
    const link = await studio.link("mac");
    const command = commandRun();
    const answers = command.run.dispatch.getMockImplementation();
    command.run.dispatch.mockImplementation((async (channel: string, args: unknown[]) => {
      if (channel === "inf:devices:home-at") return STARTED;
      if (channel === "inf:devices:link-at") return { link, host: "127.0.0.1" };
      if (channel === "inf:app:first-run")
        return { gateOpen: false, firstTurnAt: 1, untouched: false };
      return answers?.(channel as never, args as never);
    }) as never);
    await command.open().settled();
    const at = besideShell(command.doorDir, { starts: true });
    await at.start();
    expect(at.shell.firstMatesView().setsUp).toBe(true);
    expect(at.shell.setUps.ask({ do: "start", address: AT })).toBe(true);
    await expect.poll(() => at.shell.setUps.current()?.at).toBe("ready");
    expect(command.asked("inf:devices:home-at")).toEqual([[AT, { finds: true }]]);
    expect(at.shell.firstMatesView()).toMatchObject({ shown: OWN_FIRST_MATE });
    expect(at.shell.firstMatesView().rows).toHaveLength(2);
    expect(at.starter.stops).toBe(0);
  });

  it("is not offered beside a command from before it", async () => {
    const command = commandRun();
    const before = CONTRACT_CHANGES.names.filter((name) => name !== "home-at");
    await command.open(JOINED, before).settled();
    const at = besideShell(command.doorDir, { starts: true });
    await at.start();
    expect(at.shell.firstMatesView().setsUp).not.toBe(true);
    expect(at.shell.setUps.ask({ do: "start", address: AT })).toBe(false);
  });
});

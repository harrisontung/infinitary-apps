import { expect, it } from "vitest";
import { scriptedClaudeWorld } from "../../../tests/helpers/scriptedClaudeContract";
import { placed, sessionHostHooks, TASK } from "../../../tests/helpers/sessionHostWorld";
import { answerCall, type CallbackReach, type CallingTask } from "../placed/placedCallbacks";
import type { PlacedSession } from "../placed/placedSession";

/**
 * A Claude crewmate on a computer that runs work: its helpers get the rules
 * the home sent with the open, and the standing directions as the home holds
 * them when each helper starts (`helper-rules.md`).
 */

sessionHostHooks();

/** What the home answers for a crewmate whose directions are `standing`. */
const home = (standing: () => string | undefined) => {
  const calling: CallingTask = {
    task: TASK,
    deviceId: "studio",
    ledger: { begin: () => {} } as unknown as CallingTask["ledger"],
    live: async () => ({ callbacks: { helperDirections: standing } }) as unknown as PlacedSession,
  };
  const reach = { host: () => undefined } as unknown as CallbackReach;
  return () => answerCall(reach, calling, "inf:work:helper-directions", { callId: "call-1" });
};

it("gives a crewmate's helpers the rules sent with it and asks the home for its directions each time", async () => {
  const claude = await scriptedClaudeWorld();
  const at = await placed({ claude });
  try {
    let standing: string | undefined = "First direction.";
    at.home.route(
      "inf:work:helper-directions",
      home(() => standing),
    );
    const spec = { ...at.spec, binding: { backend: "claude" as const }, model: claude.model };
    await at.order("inf:session:open", [
      { orderId: `open:${TASK}:1`, task: TASK, spec: { ...spec, helperRules: "Helper rules." } },
    ]);
    const helpers = at.opened.at(-1)?.helpers;
    expect(helpers?.rules).toBe("Helper rules.");
    expect(await helpers?.directions?.(new AbortController().signal)).toBe("First direction.");
    standing = undefined;
    expect(await helpers?.directions?.(new AbortController().signal)).toBeUndefined();
    // With the home out of reach, the request ends when the helper stops waiting; none stays queued.
    const away = at.home.hold("inf:work:helper-directions");
    const asking = new AbortController();
    const waiting = Promise.resolve(helpers?.directions?.(asking.signal));
    await away.reached;
    asking.abort();
    await expect(waiting).rejects.toThrow();
    away.open();
  } finally {
    if (!claude.released()) claude.endClient();
  }
});

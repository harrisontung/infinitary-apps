import type { AuthPromptView } from "@shared/providers";
import type { NamedSignInFlow } from "@shared/signIns";
import { namedSignInFlowSchema } from "@shared/signIns";
import { describe, expect, it } from "vitest";
import { NoLoginSessionError } from "../claude/loginSession";
import type { AuthInteractionBridge } from "../pi/piAuth";
import { NamedSignIns } from "./namedSignIns";
import { SignInFlows } from "./signInFlows";

/**
 * Intent: a sign-in a phone started is that phone's alone: "an answer reaches
 * only the sign-in that asked", and "a cancelled sign-in takes nothing". The
 * registry under test is the home's own; only the provider's login stands in.
 */
const CLAUDE = { providerId: "anthropic-claude" };
const ask = (promptId: string): AuthPromptView => ({
  promptId,
  providerId: CLAUDE.providerId,
  kind: "manual_code",
  message: "Paste the code",
});
const settled = () => new Promise((resolve) => setImmediate(resolve));

function world() {
  const said: NamedSignInFlow[] = [];
  const flows = new SignInFlows((flow) => said.push(namedSignInFlowSchema.parse(flow)));
  return { said, flows, named: new NamedSignIns(flows) };
}

/** A login that asks once and answers with what it was given. */
const pasting =
  (promptId: string, took: string[]) =>
  async (stoppable: <T>(work: (bridge: AuthInteractionBridge) => Promise<T>) => Promise<T>) =>
    stoppable(async (bridge) => {
      bridge.notify({
        providerId: CLAUDE.providerId,
        kind: "auth_url",
        message: "Sign in",
        url: "https://claude.example/authorize",
      });
      took.push(await bridge.prompt(ask(promptId)));
      return { id: `acct-${promptId}` };
    });

describe("a sign-in a view named", () => {
  it("answers once started, says each step whole, and ends with the account", async () => {
    const { said, flows, named } = world();
    const took: string[] = [];
    expect(named.start("one", CLAUDE, pasting("p1", took))).toEqual({ signInId: "one" });
    await settled();
    expect(flows.view("one")).toMatchObject({
      link: "https://claude.example/authorize",
      prompt: { promptId: "p1" },
    });
    named.answer("one", "p1", "the-code");
    await settled();
    expect(took).toEqual(["the-code"]);
    expect(flows.view("one")?.ended).toEqual({ outcome: "signed-in", accountId: "acct-p1" });
    expect(said.map((flow) => flow.step)).toEqual(said.map((_, index) => index + 1));
    expect(JSON.stringify(said)).not.toContain("the-code");
  });

  it("is the same sign-in when asked again by the same name, and refuses the name for another account", async () => {
    const { named } = world();
    const took: string[] = [];
    let runs = 0;
    const run: Parameters<NamedSignIns["start"]>[2] = (stoppable) => {
      runs += 1;
      return pasting("p1", took)(stoppable);
    };
    named.start("one", CLAUDE, run);
    named.start("one", CLAUDE, run);
    await settled();
    expect(runs).toBe(1);
    expect(() => named.start("one", { providerId: "xai" }, run)).toThrow("another account");
  });

  it("hands an answer only to the sign-in and prompt it names", async () => {
    const { named } = world();
    const one: string[] = [];
    const two: string[] = [];
    named.start("one", CLAUDE, pasting("p1", one));
    named.start("two", CLAUDE, pasting("p2", two));
    await settled();
    expect(() => named.answer("two", "p1", "for-one")).toThrow("no longer waiting");
    expect(() => named.answer("three", "p1", "for-one")).toThrow("no longer running");
    named.answer("one", "p1", "for-one");
    expect(() => named.answer("one", "p1", "again")).toThrow("no longer");
    await settled();
    expect([one, two]).toEqual([["for-one"], []]);
  });

  it("takes nothing once cancelled, and leaves the other sign-in running", async () => {
    const { flows, named } = world();
    const one: string[] = [];
    const two: string[] = [];
    named.start("one", CLAUDE, pasting("p1", one));
    named.start("two", CLAUDE, pasting("p2", two));
    await settled();
    named.cancel("one");
    expect(() => named.answer("one", "p1", "late")).toThrow("no longer running");
    await settled();
    expect(one).toEqual([]);
    expect(flows.view("one")?.ended).toEqual({ outcome: "cancelled" });
    named.answer("two", "p2", "for-two");
    await settled();
    expect(two).toEqual(["for-two"]);
  });

  it("says a failure in its words, and that nobody is logged in to the Mac as its own stop", async () => {
    const { flows, named } = world();
    named.start("one", CLAUDE, () => Promise.reject(new Error("The provider refused it.")));
    named.start("two", CLAUDE, () => Promise.reject(new NoLoginSessionError()));
    await settled();
    expect(flows.view("one")?.ended).toEqual({
      outcome: "failed",
      error: "The provider refused it.",
    });
    expect(flows.view("two")?.ended).toMatchObject({ outcome: "failed", stop: "no-login-session" });
    expect(flows.view("two")?.ended?.error).toContain("Nobody is logged in to that Mac");
  });

  it("says by its own clock that the code ran out, and not when it failed before that", async () => {
    const { flows, named } = world();
    const failing =
      (expiresAt: number): Parameters<NamedSignIns["start"]>[2] =>
      (stoppable) =>
        stoppable(async (bridge) => {
          bridge.notify({
            ...{ providerId: "xai", kind: "device_code", message: "Enter the code" },
            ...{ userCode: "WXYZ", expiresAt },
          });
          throw new Error("Device flow timed out");
        });
    named.start("late", { providerId: "xai" }, failing(Date.now() - 1));
    named.start("early", { providerId: "xai" }, failing(Date.now() + 60_000));
    await settled();
    expect(flows.view("late")?.ended?.stop).toBe("code-expired");
    expect(flows.view("early")?.ended?.stop).toBeUndefined();
  });
});

import type { NamedSignInFlow, SignInStep } from "@shared/signIns";

/** Ended flows kept so a view that was away reads how its own ended. */
const ENDED_KEPT = 32;

/**
 * Every sign-in a view named (`named-sign-ins.md`), as that view draws it:
 * whole after each step, so a view that was in the background reads one flow
 * and is current. A flow never holds what was typed. Kept in memory only: a
 * sign-in never outlives the run it began in.
 */
export class SignInFlows {
  private readonly flows = new Map<string, NamedSignInFlow>();

  constructor(private readonly changed: (flow: NamedSignInFlow) => void) {}

  view(signInId: string): NamedSignInFlow | null {
    return this.flows.get(signInId) ?? null;
  }

  begin(flow: Pick<NamedSignInFlow, "signInId" | "deviceId" | "providerId" | "accountId">): void {
    this.put({ ...flow, step: 1 });
    const ended = [...this.flows.values()].filter((entry) => entry.ended);
    for (const old of ended.slice(0, Math.max(0, ended.length - ENDED_KEPT)))
      this.flows.delete(old.signInId);
  }

  /** Records one step. A flow that ended takes no more, and one nobody named has none here. */
  step(signInId: string, step: SignInStep, stop?: NonNullable<NamedSignInFlow["ended"]>["stop"]) {
    const flow = this.flows.get(signInId);
    if (!flow || flow.ended) return;
    const next = { ...flow, step: flow.step + 1 };
    if (step.kind === "prompt") return this.put({ ...next, prompt: step.prompt });
    if (step.kind === "notice")
      return this.put({
        ...next,
        notice: step.notice,
        ...(step.notice.url ? { link: step.notice.url } : {}),
        ...(step.notice.userCode
          ? {
              code: {
                userCode: step.notice.userCode,
                ...(step.notice.expiresAt === undefined
                  ? {}
                  : { expiresAt: step.notice.expiresAt }),
              },
            }
          : {}),
      });
    const { prompt: _prompt, ...rest } = next;
    const ranOut = flow.code?.expiresAt !== undefined && Date.now() >= flow.code.expiresAt;
    const why = stop ?? (step.outcome === "failed" && ranOut ? "code-expired" : undefined);
    this.put({
      ...rest,
      ended: {
        outcome: step.outcome === "signs-in-there" ? "failed" : step.outcome,
        ...(step.accountId ? { accountId: step.accountId } : {}),
        ...(step.error ? { error: step.error } : {}),
        ...(why ? { stop: why } : {}),
      },
    });
  }

  /** The prompt was answered, or waits again after a send that never left. */
  asks(signInId: string, prompt: NamedSignInFlow["prompt"]): void {
    const flow = this.flows.get(signInId);
    if (!flow || flow.ended) return;
    const { prompt: _prompt, ...rest } = flow;
    this.put({ ...rest, step: flow.step + 1, ...(prompt ? { prompt } : {}) });
  }

  private put(flow: NamedSignInFlow): void {
    // Re-set so the map's order is the order flows last moved.
    this.flows.delete(flow.signInId);
    this.flows.set(flow.signInId, flow);
    this.changed(flow);
  }
}

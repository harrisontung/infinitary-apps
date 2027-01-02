import type { NamedSignInFlow, SignInStep } from "@shared/signIns";
import { background } from "../background";
import { NoLoginSessionError } from "../claude/loginSession";
import type { SignInBridge } from "../computers/computers";
import type { AuthInteractionBridge } from "../pi/piAuth";
import type { SignInFlows } from "./signInFlows";

const cancelled = () => new Error("Sign in cancelled");

type Running = {
  readonly abort: AbortController;
  /** The one answer this sign-in waits for, by the prompt that asked. */
  waiting?: { promptId: string; resolve: (value: string) => void; reject: (why: Error) => void };
};

type What = Pick<NamedSignInFlow, "providerId" | "accountId">;

/**
 * The home's own sign-ins that a view named (`named-sign-ins.md`), each apart
 * from every other. Its steps go only to its own flow, never to the windows'
 * shared prompt; an answer reaches it only by its own id and the prompt it
 * waits on; and once cancelled it takes nothing. Nothing opens a browser
 * here: the page is the asking view's to show.
 */
export class NamedSignIns {
  private readonly running = new Map<string, Running>();

  constructor(private readonly flows: SignInFlows) {}

  has(signInId: string): boolean {
    return this.running.has(signInId);
  }

  /**
   * Starts one and answers at once. Asked again with the same id it is the
   * same sign-in, so a view unsure its request arrived sends it again.
   */
  start(
    signInId: string,
    what: What,
    run: (stoppable: SignInBridge["stoppable"]) => Promise<{ id: string } | { signInId: string }>,
  ): { signInId: string } {
    const known = this.flows.view(signInId);
    if (known) {
      if (known.providerId !== what.providerId || known.accountId !== what.accountId)
        throw new Error("That sign-in is for another account.");
      return { signInId };
    }
    const entry: Running = { abort: new AbortController() };
    this.running.set(signInId, entry);
    this.flows.begin({ signInId, ...what });
    const bridge = this.bridge(signInId, entry);
    background.start(
      "run-named-sign-in",
      Promise.resolve()
        .then(() => run((work) => work(bridge)))
        .then(
          (account) =>
            this.end(signInId, {
              kind: "ended",
              outcome: "signed-in",
              ...("id" in account ? { accountId: account.id } : {}),
            }),
          (caught: unknown) =>
            entry.abort.signal.aborted
              ? this.end(signInId, { kind: "ended", outcome: "cancelled" })
              : this.end(
                  signInId,
                  {
                    kind: "ended",
                    outcome: "failed",
                    error: caught instanceof Error ? caught.message : String(caught),
                  },
                  caught instanceof NoLoginSessionError ? "no-login-session" : undefined,
                ),
        ),
    );
    return { signInId };
  }

  /** What was typed or chosen for one prompt, handed on once; null stops the sign-in. */
  answer(signInId: string, promptId: string, value: string | null): { ok: true } {
    const entry = this.running.get(signInId);
    if (!entry || entry.abort.signal.aborted) throw new Error("That sign-in is no longer running.");
    const waiting = entry.waiting;
    if (waiting?.promptId !== promptId)
      throw new Error("That sign-in is no longer waiting for an answer.");
    if (value === null) return this.cancel(signInId);
    entry.waiting = undefined;
    this.flows.asks(signInId, undefined);
    waiting.resolve(value);
    return { ok: true };
  }

  /** Stops one. It ends once its store has let go, and takes no answer from here on. */
  cancel(signInId: string): { ok: true } {
    const entry = this.running.get(signInId);
    if (!entry) return { ok: true };
    const waiting = entry.waiting;
    entry.waiting = undefined;
    entry.abort.abort();
    waiting?.reject(cancelled());
    this.flows.asks(signInId, undefined);
    return { ok: true };
  }

  private bridge(signInId: string, entry: Running): AuthInteractionBridge {
    return {
      signal: entry.abort.signal,
      prompt: (prompt) =>
        new Promise<string>((resolve, reject) => {
          if (entry.abort.signal.aborted) return reject(cancelled());
          // A flow asks one thing at a time: a newer prompt takes the place of the one before.
          entry.waiting?.reject(cancelled());
          entry.waiting = { promptId: prompt.promptId, resolve, reject };
          this.flows.step(signInId, { kind: "prompt", prompt });
        }),
      notify: (notice) => {
        if (!entry.abort.signal.aborted) this.flows.step(signInId, { kind: "notice", notice });
      },
      openExternal: async () => {},
    };
  }

  private end(signInId: string, ended: SignInStep, stop?: "no-login-session"): void {
    this.running.get(signInId)?.waiting?.reject(cancelled());
    this.running.delete(signInId);
    this.flows.step(signInId, ended, stop);
  }
}

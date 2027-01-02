import type { AccountView } from "@shared/accounts";
import type { ProviderView } from "@shared/providers";
import type { NamedSignInFlow } from "@shared/signIns";
import { describe, expect, it } from "vitest";
import {
  type PhoneSignInEvent,
  type PhoneSignInFacts,
  type PhoneSignInOutput,
  signInHomePage,
  signInPage,
} from "./phoneSignIn";

// The step both phone apps draw while a subscription is connected, renewed or managed
// (docs/ios.md, "Subscriptions from the phone"): what each provider asks, in order, and what a
// refusal, an expired code, a cancel and an unreachable or older home say. The rules on who may
// send what, across every order of events, are tests/phone-sign-in-rules.bounded.test.ts.

function offer(id: string, name: string, more: Partial<ProviderView> = {}): ProviderView {
  return {
    id,
    name,
    tier: "subscription",
    authTypes: ["oauth"],
    connected: false,
    billedPerToken: false,
    ...more,
  };
}

const PROVIDERS: ProviderView[] = [
  offer("anthropic-claude", "Claude"),
  offer("openai-codex", "Codex"),
  offer("kimi-coding", "Kimi Code"),
  offer("xai", "Grok"),
  offer("github-copilot", "GitHub Copilot"),
  offer("google-antigravity", "Antigravity", { oneAccount: true }),
  offer("openrouter", "OpenRouter", { tier: "key", authTypes: ["api_key"] }),
];

const ACCOUNT: AccountView = {
  id: "acct-1",
  providerId: "openai-codex",
  kind: "subscription_oauth",
  label: "Work",
  enabled: true,
  pinned: false,
  connected: false,
  createdAt: 1,
};

type Said = PhoneSignInEvent extends infer E
  ? E extends PhoneSignInEvent
    ? Omit<E, "fresh">
    : never
  : never;

class Phone {
  facts: PhoneSignInFacts = {
    home: "harbor",
    takes: true,
    canChange: true,
    reached: true,
    accounts: [],
    providers: PROVIDERS,
    devices: [],
  };
  out: PhoneSignInOutput = { state: { at: "closed", cancels: [] }, step: null, effects: [] };
  private names = 0;
  private said = 0;

  constructor(facts: Partial<PhoneSignInFacts> = {}) {
    Object.assign(this.facts, facts);
  }

  happen(event: Said): this {
    this.names += 1;
    this.out = signInPage({
      state: this.out.state,
      event: { ...event, fresh: `n${this.names}` } as PhoneSignInEvent,
      facts: this.facts,
    });
    return this;
  }

  press(id: string): this {
    return this.happen({ type: "press", id });
  }

  /** Its owner answers the one ask the last event raised. */
  owner(answer: "yes" | "no" | "no-lock" = "yes"): this {
    const ask = this.out.effects.find((effect) => effect.do === "confirm");
    if (!ask) throw new Error("nothing asked its owner");
    return this.happen({ type: "confirmed", id: ask.id, answer });
  }

  /** The home says where the running sign-in stands. */
  home(standing: Omit<NamedSignInFlow, "signInId" | "step" | "providerId">): this {
    this.said += 1;
    const { signInId, providerId } = this.out.state;
    if (!signInId || !providerId) throw new Error("no sign-in runs");
    return this.happen({
      type: "flow",
      flow: { signInId, providerId, step: this.said, ...standing },
    });
  }

  sent(): { channel: string; args: unknown[] }[] {
    return this.out.effects.flatMap((effect) =>
      effect.do === "send" ? [{ channel: effect.channel, args: effect.args }] : [],
    );
  }

  get step() {
    if (!this.out.step) throw new Error("nothing is drawn");
    return this.out.step;
  }

  buttons(): string[] {
    return this.step.buttons.map((button) => button.id);
  }
}

const connect = (providerId: string, facts?: Partial<PhoneSignInFacts>) =>
  new Phone(facts).happen({ type: "connect", providerId });

describe("which subscriptions a phone offers", () => {
  it("leads Home with Codex, Claude and Grok, and counts the rest", () => {
    const { facts } = new Phone();
    expect(signInHomePage({ facts })).toEqual({
      title: "Connect a subscription to begin",
      line: "Your first mate on harbor needs one to answer you.",
      choices: [
        { id: "provider:openai-codex", label: "Codex" },
        { id: "provider:anthropic-claude", label: "Claude" },
        { id: "provider:xai", label: "Grok" },
        { id: "more", label: "4 more" },
      ],
      box: "Connect a subscription first",
    });
    expect(signInHomePage({ facts, more: true }).choices).toHaveLength(PROVIDERS.length);
  });

  it("names the home to update when it cannot name a sign-in, and offers nothing", () => {
    const facts = { ...new Phone().facts, takes: false };
    const home = signInHomePage({ facts });
    expect(home.choices).toEqual([]);
    expect(home.problem).toContain("Update Infinitary on harbor");
    const phone = connect("openai-codex", { takes: false });
    expect(phone.step.lines).toEqual([home.problem]);
    expect(phone.out.effects.some((effect) => effect.do === "confirm")).toBe(false);
  });

  it("starts nothing from a phone that only reads", () => {
    const phone = connect("openai-codex", { canChange: false });
    expect(phone.buttons()).toEqual(["close"]);
    expect(phone.out.effects.some((effect) => effect.do === "confirm")).toBe(false);
  });

  it("offers no second account of a provider that keeps one", () => {
    const phone = new Phone({ accounts: [{ ...ACCOUNT, providerId: "google-antigravity" }] });
    phone.happen({ type: "connect" }).press("more");
    expect(phone.step.choices.map((choice) => choice.id)).not.toContain(
      "provider:google-antigravity",
    );
  });
});

describe("a code to type on the provider's page", () => {
  it("takes Codex's code instead of its browser, then shows it, then says it is connected", () => {
    const phone = connect("openai-codex");
    expect(phone.out.effects).toContainEqual({
      do: "confirm",
      id: "n1",
      reason: "Connect Codex on harbor",
    });
    phone.owner();
    expect(phone.sent()).toEqual([
      { channel: "inf:accounts:add", args: ["openai-codex", "oauth", { signInId: "n1" }] },
    ]);
    phone.home({
      prompt: {
        promptId: "p1",
        providerId: "openai-codex",
        kind: "select",
        message: "How do you want to sign in?",
        options: [
          { id: "browser", label: "Browser" },
          { id: "device_code", label: "Code" },
        ],
      },
    });
    expect(phone.sent()).toEqual([
      { channel: "inf:auth:prompt-reply", args: ["p1", "device_code", "n1"] },
    ]);
    phone.home({ link: "https://auth.openai.com/codex/device", code: { userCode: "WDJB-MJHT" } });
    expect(phone.step).toMatchObject({
      code: "WDJB-MJHT",
      waiting: "Waiting for openai.com...",
      foot: "harbor finishes the sign-in and keeps it. This phone keeps nothing.",
    });
    expect(phone.press("copy-open").out.effects).toEqual([
      { do: "copy", text: "WDJB-MJHT" },
      { do: "open", url: "https://auth.openai.com/codex/device" },
    ]);
    phone.home({ ended: { outcome: "signed-in", accountId: "acct-9" } });
    expect(phone.step.title).toBe("Codex is connected on harbor.");
    expect(phone.buttons()).toEqual(["done"]);
    expect(phone.press("done").out.step).toBeNull();
  });

  it("asks where a Copilot account lives first, and refuses an address that is not one", () => {
    const phone = connect("github-copilot");
    expect(phone.step.choices.map((choice) => choice.id)).toEqual(["github", "enterprise"]);
    phone.press("enterprise");
    expect(phone.step).toMatchObject({
      title: "Connect GitHub Copilot",
      field: { label: "GitHub Enterprise address" },
    });
    phone.happen({ type: "typed", value: "not an address" });
    expect(phone.step.problem).toContain("company.ghe.com");
    expect(phone.out.effects).toEqual([]);
    phone.happen({ type: "typed", value: "https://acme.ghe.com/" }).owner();
    expect(phone.sent()[0]?.args[2]).toEqual({
      signInId: phone.out.state.signInId,
      enterpriseHost: "acme.ghe.com",
    });
  });

  it("offers a new code once the last one ran out", () => {
    const phone = connect("xai").owner();
    phone.home({
      link: "https://accounts.x.ai/device",
      code: { userCode: "AB", expiresAt: 9_000 },
    });
    // The phone's clock runs behind the home's, which alone says the code ran out.
    phone.home({
      code: { userCode: "AB", expiresAt: 9_000 },
      ended: { outcome: "failed", error: "timed out", stop: "code-expired" },
    });
    expect(phone.step.problem).toContain("expired");
    phone.press("retry");
    expect(phone.owner().sent()[0]?.channel).toBe("inf:accounts:add");
    expect(phone.out.state.signInId).not.toBe("n1");
  });
});

describe("a page, then a pasted code", () => {
  it("names the one sign-in and prompt Claude's code is for", () => {
    const phone = connect("anthropic-claude").owner();
    phone.home({
      link: "https://claude.ai/oauth/authorize?code=true",
      prompt: {
        promptId: "p1",
        providerId: "anthropic-claude",
        kind: "manual_code",
        message: "Paste the code",
      },
    });
    expect(phone.step.lines[0]).toBe("Sign in on Claude's page, then copy the code it shows.");
    expect(phone.step.field).toMatchObject({
      label: "Paste the code here",
      answer: { signInId: phone.out.state.signInId, promptId: "p1" },
    });
    expect(phone.press("open").out.effects).toEqual([
      { do: "open", url: "https://claude.ai/oauth/authorize?code=true" },
    ]);
  });

  it("installs Claude Code first where it is missing, then goes on by itself", () => {
    const phone = connect("anthropic-claude").happen({ type: "press", id: "cancel" });
    phone.happen({ type: "sent", id: "missing", ok: true, value: ["claude"] });
    phone.press("provider:anthropic-claude");
    expect(phone.step.title).toBe("Install Claude Code");
    phone.press("install");
    expect(phone.sent()).toEqual([{ channel: "inf:auth:install-client", args: ["claude"] }]);
    expect(phone.press("install").out.effects).toEqual([]);
    phone.happen({ type: "sent", id: "install", ok: true, value: true });
    phone.happen({ type: "sent", id: "missing", ok: true, value: [] });
    expect(phone.buttons()).toEqual(["go", "cancel"]);
  });

  it("keeps an install the phone lost sight of as running, and asks after it on return", () => {
    const phone = new Phone().happen({ type: "connect" });
    phone.happen({ type: "sent", id: "missing", ok: true, value: ["claude"] });
    phone.press("provider:anthropic-claude").press("install");
    phone.facts = { ...phone.facts, reached: false };
    phone.happen({ type: "sent", id: "install", ok: false, away: true });
    expect(phone.step.problem).toBeUndefined();
    expect(phone.step.lines[0]).toContain("harbor is out of reach.");
    expect(phone.step.waiting).toBe("Installing…");
    phone.facts = { ...phone.facts, reached: true };
    phone.happen({ type: "reached" });
    expect(phone.sent()).toContainEqual({ channel: "inf:auth:install-client", args: ["claude"] });
    phone.happen({ type: "sent", id: "install", ok: true, value: true });
    phone.happen({ type: "sent", id: "missing", ok: true, value: [] });
    expect(phone.buttons()).toEqual(["go", "cancel"]);
  });

  it("says an install that failed there failed, and lets it run again", () => {
    const phone = new Phone().happen({ type: "connect" });
    phone.happen({ type: "sent", id: "missing", ok: true, value: ["claude"] });
    phone.press("provider:anthropic-claude").press("install");
    phone.happen({ type: "sent", id: "install", ok: true, value: false });
    expect(phone.step.problem).toBeTruthy();
    expect(phone.press("install").sent()).toHaveLength(1);
  });

  it("asks for a cancelled install no more, and says nothing of it on a later step", () => {
    const phone = new Phone().happen({ type: "connect" });
    phone.happen({ type: "sent", id: "missing", ok: true, value: ["claude"] });
    phone.press("provider:anthropic-claude").press("install");
    phone.facts = { ...phone.facts, reached: false };
    phone.happen({ type: "sent", id: "install", ok: false, away: true });
    phone.press("cancel");
    phone.facts = { ...phone.facts, reached: true };
    phone.happen({ type: "reached" });
    expect(phone.sent().map(({ channel }) => channel)).not.toContain("inf:auth:install-client");

    phone.press("provider:anthropic-claude").press("install").press("cancel");
    phone.press("provider:github-copilot");
    phone.happen({ type: "sent", id: "install", ok: true, value: false });
    expect(phone.step.title).toBe("Where is your Copilot account?");
    expect(phone.step.problem).toBeUndefined();
    // What is installed there is read again, so Claude's next step fits it.
    expect(phone.sent().map(({ channel }) => channel)).toContain("inf:auth:missing-clients");
  });

  it("says nobody is logged in to that Mac, and offers to check again or connect another", () => {
    const phone = connect("anthropic-claude").owner();
    phone.home({
      ended: { outcome: "failed", error: "Nobody is logged in.", stop: "no-login-session" },
    });
    expect(phone.step.problem).toBe("Nobody is logged in.");
    expect(phone.step.buttons.slice(0, 2)).toMatchObject([
      { id: "retry", label: "Check again" },
      { id: "another", label: "Connect another subscription" },
    ]);
  });

  it("shows Antigravity's terms before it asks its owner", () => {
    const phone = connect("google-antigravity");
    expect(phone.out.effects.some((effect) => effect.do === "confirm")).toBe(false);
    expect(phone.step.links).toHaveLength(3);
    phone.press("go");
    expect(phone.out.effects).toContainEqual(expect.objectContaining({ do: "confirm" }));
  });

  it("gives the line to run where Antigravity's own program is missing", () => {
    const command = "curl -fsSL https://antigravity.google/cli/install.sh | bash";
    const missing = offer("google-antigravity", "Antigravity", {
      authTypes: [],
      unavailable: { note: "Not installed", detail: "not installed", command },
    });
    const phone = connect("google-antigravity", { providers: [missing] });
    expect(phone.step.command).toBe(command);
    expect(phone.press("copy-command").out.effects).toEqual([{ do: "copy", text: command }]);
    phone.facts = { ...phone.facts, providers: PROVIDERS };
    expect(phone.happen({ type: "look" }).step.links).toHaveLength(3);
  });
});

describe("a typed key", () => {
  it("asks for the key in a hidden field, and again when the home refuses it", () => {
    const phone = connect("openrouter").owner();
    expect(phone.sent()[0]?.args[1]).toBe("api_key");
    const prompt = {
      promptId: "p1",
      providerId: "openrouter",
      kind: "secret",
      message: "Enter your key",
    } as const;
    phone.home({ prompt });
    expect(phone.step.field).toMatchObject({ secret: true, answer: { promptId: "p1" } });
    phone.happen({ type: "answered", promptId: "p1", ok: false, error: "That key was refused." });
    expect(phone.step.problem).toBe("That key was refused.");
    expect(phone.step.field?.answer?.promptId).toBe("p1");
  });
});

describe("Amazon Bedrock's profile and region", () => {
  it("says what each field is for once, as its label", () => {
    const phone = connect("amazon-bedrock", {
      providers: [offer("amazon-bedrock", "Amazon Bedrock", { tier: "key" })],
    }).owner();
    const message = "AWS region";
    phone.home({
      prompt: { promptId: "p1", providerId: "amazon-bedrock", kind: "text", message },
    });
    expect(phone.step.field).toMatchObject({ label: message, secret: false });
    expect(phone.step.lines).toEqual([]);
  });
});

describe("what stops a sign-in", () => {
  it("changes nothing when its owner says no, or has no passcode to say yes with", () => {
    const refused = connect("xai").owner("no");
    expect(refused.sent()).toEqual([]);
    expect(refused.step.problem).toBe("Not confirmed. Nothing was changed.");
    const open = connect("xai").owner("no-lock");
    expect(open.sent()).toEqual([]);
    expect(open.step.problem).toContain("Set a passcode");
  });

  it("tells the home to stop on cancel, and again on each return until it hears", () => {
    const phone = connect("xai").owner();
    const id = phone.out.state.signInId;
    const stop = { channel: "inf:auth:cancel", args: [id] };
    expect(phone.press("cancel").sent()).toEqual([stop]);
    phone.happen({ type: "sent", id: `cancel:${id}`, ok: false, away: true });
    expect(phone.happen({ type: "reached" }).sent()).toContainEqual(stop);
    phone.happen({ type: "sent", id: `cancel:${id}`, ok: true });
    expect(phone.happen({ type: "reached" }).sent()).toEqual([]);
  });

  it("hides the field while the home is out of reach, and reads the same sign-in on return", () => {
    const phone = connect("openrouter").owner();
    phone.home({
      prompt: { promptId: "p1", providerId: "openrouter", kind: "secret", message: "Key" },
    });
    phone.facts = { ...phone.facts, reached: false };
    phone.happen({ type: "look" });
    expect(phone.step.field).toBeUndefined();
    expect(phone.step.lines[0]).toContain("harbor is out of reach.");
    phone.facts = { ...phone.facts, reached: true };
    phone.happen({ type: "reached" });
    expect(phone.sent()).toContainEqual({
      channel: "inf:auth:flow",
      args: [phone.out.state.signInId],
    });
    phone.happen({
      type: "sent",
      id: `read:${phone.out.state.signInId}`,
      ok: true,
      value: null,
    });
    expect(phone.step.problem).toContain("no longer running this sign-in");
  });

  it("shows the provider's own refusal and starts afresh on another try", () => {
    const phone = connect("xai").owner();
    phone.home({ ended: { outcome: "failed", error: "access_denied" } });
    expect(phone.step.problem).toBe("access_denied");
    expect(phone.buttons()).toEqual(["retry", "another", "close"]);
  });
});

describe("an account already there", () => {
  const manage = (account: Partial<AccountView> = {}) =>
    new Phone({ accounts: [{ ...ACCOUNT, ...account }] }).happen({
      type: "manage",
      accountId: ACCOUNT.id,
    });

  it("leads a lapsed one with signing in again, beside another subscription", () => {
    expect(manage().buttons()).toEqual(["again", "another", "rename", "pause", "remove"]);
    expect(manage({ connected: true, enabled: false }).buttons()).toEqual([
      "again",
      "rename",
      "resume",
      "remove",
    ]);
  });

  it("opens a card's own account, on the computer it names, at its owner's yes", () => {
    const phone = new Phone({ accounts: [ACCOUNT] }).happen({ type: "again", account: ACCOUNT.id });
    expect(phone.out.effects).toContainEqual(
      expect.objectContaining({ do: "confirm", reason: "Sign in to Work again on harbor" }),
    );
    expect(phone.owner().sent()).toEqual([
      {
        channel: "inf:accounts:sign-in",
        args: [ACCOUNT.id, { signInId: phone.out.state.signInId }],
      },
    ]);
    const elsewhere = new Phone().happen({ type: "again", account: "acct-2@device-7" });
    expect(elsewhere.out.state).toMatchObject({ accountId: "acct-2", deviceId: "device-7" });
  });

  it("asks nothing for a custom connection's card, and names the computer to do it on", () => {
    const custom = { ...ACCOUNT, providerId: "fm-custom-0123456789abcdef" };
    const phone = new Phone({ accounts: [custom] }).happen({ type: "again", account: ACCOUNT.id });
    expect(phone.out.effects.some((effect) => effect.do === "confirm")).toBe(false);
    expect(phone.step.problem).toBe("Do this on harbor.");
    expect(phone.buttons()).not.toContain("again");
  });

  it("renames, pauses and resumes without an ask", () => {
    const phone = manage().press("rename");
    expect(phone.step.field?.value).toBe("Work");
    phone.happen({ type: "typed", value: " Team " });
    expect(phone.sent()).toEqual([{ channel: "inf:accounts:rename", args: [ACCOUNT.id, "Team"] }]);
    phone.happen({ type: "sent", id: "rename", ok: true });
    expect(phone.press("pause").sent()).toEqual([
      { channel: "inf:accounts:set-enabled", args: [ACCOUNT.id, false] },
    ]);
    phone.happen({ type: "sent", id: "pause", ok: false, error: "It is busy." });
    expect(phone.step.problem).toBe("It is busy.");
  });

  it("removes one only after both its own question and its owner's yes", () => {
    const phone = manage().press("remove");
    expect(phone.sent()).toEqual([]);
    phone.press("remove-yes");
    expect(phone.sent()).toEqual([]);
    phone.owner();
    expect(phone.sent()).toEqual([{ channel: "inf:accounts:remove", args: [ACCOUNT.id] }]);
    phone.happen({ type: "sent", id: phone.out.state.working ?? "", ok: true });
    expect(phone.out.step).toBeNull();
  });
});

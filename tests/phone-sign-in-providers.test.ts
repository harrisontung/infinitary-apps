import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { AccountView } from "@shared/accounts";
import type { Card } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import type { ProviderView } from "@shared/providers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  type PhoneSignInEvent,
  type PhoneSignInOutput,
  signInPage,
} from "../src/renderer/src/settings/phoneSignIn";
import {
  BEDROCK_KEY,
  BEDROCK_PROFILE,
  installBedrockProfile,
  startBedrockStandIn,
} from "./e2e/scenarios/bedrock";
import { startPhoneHome } from "./helpers/phoneHome";
import { PHONE_CLAUDE_CODE, PHONE_ENTERPRISE } from "./helpers/phoneSignIns";
import { scratchDir } from "./helpers/scratchDirs";

// Every provider a phone can connect, finished from a phone. The journeys on the phones walk Codex,
// Grok, Claude and OpenRouter; this file owns the others, what the home then holds, and the card a turn
// raises once the first mate's own sign-in lapses.
// Fixture: the phone check's own home with no subscription (tests/helpers/phoneSignIns.ts), asked as a
// paired phone asks it, by the step both apps run. Every provider is answered in this process.
// Budget: two local TLS homes with a paired client, and each code's fixed 1 s between two polls.
vi.setConfig({ testTimeout: 10_000 });
const HOME = "Test Mac mini";
const KEYS = { opencode: "invented-opencode-key", wrongCode: "not-the-code" };

type Ask = Parameters<Parameters<Awaited<ReturnType<typeof startPhoneHome>>["asPhone"]>[0]>[0];

/** A phone: the step both apps run, its owner who says yes, and the paired connection. */
class Phone {
  private out: PhoneSignInOutput = {
    state: { at: "closed", cancels: [] },
    step: null,
    effects: [],
  };
  private accounts: AccountView[] = [];
  private providers: ProviderView[] = [];
  /** Everything the home said of a sign-in, and every step drawn: nowhere a typed answer may be. */
  readonly seen: unknown[] = [];
  readonly opened: string[] = [];

  constructor(private readonly ask: Ask) {}

  async read<Value>(channel: string, args: unknown[] = []): Promise<Value> {
    const line = await this.ask(channel, args);
    if (line.ok !== true) throw new Error(`${channel}: ${JSON.stringify(line)}`);
    return line.value as Value;
  }

  get step() {
    if (!this.out.step) throw new Error("The phone shows no step");
    return this.out.step;
  }

  async happen(event: Omit<PhoneSignInEvent, "fresh">): Promise<void> {
    if (this.providers.length === 0) await this.refresh();
    this.out = signInPage({
      state: this.out.state,
      event: { ...event, fresh: randomUUID() } as PhoneSignInEvent,
      facts: {
        home: HOME,
        takes: true,
        canChange: true,
        reached: true,
        accounts: this.accounts,
        providers: this.providers,
        devices: [],
      },
    });
    this.seen.push(this.out);
    for (const effect of this.out.effects) {
      if (effect.do === "confirm")
        await this.happen({ type: "confirmed", id: effect.id, answer: "yes" } as never);
      if (effect.do === "open") this.opened.push(effect.url);
      if (effect.do === "refresh") await this.refresh();
      if (effect.do !== "send") continue;
      const line = await this.ask(effect.channel, effect.args);
      this.seen.push(line);
      await this.happen({
        type: "sent",
        id: effect.id,
        ok: line.ok === true,
        value: line.value,
        error: line.error,
      } as never);
    }
  }

  press(id: string) {
    return this.happen({ type: "press", id } as never);
  }

  /** What is typed goes to the sign-in its field names, never through the step. */
  async type(value: string): Promise<void> {
    const answer = this.step.field?.answer;
    if (!answer) return this.happen({ type: "typed", value } as never);
    await this.read("inf:auth:prompt-reply", [answer.promptId, value, answer.signInId]);
    await this.happen({ type: "answered", promptId: answer.promptId, ok: true } as never);
  }

  /** Waits for a step, reading the sign-in again as a phone back in front does. */
  async until(shows: (step: NonNullable<PhoneSignInOutput["step"]>) => unknown) {
    await expect
      .poll(
        async () => {
          if (!shows(this.step)) await this.happen({ type: "reached" } as never);
          return Boolean(shows(this.step));
        },
        { interval: 100 },
      )
      .toBe(true);
    return this.step;
  }

  private async refresh(): Promise<void> {
    this.accounts = await this.read("inf:accounts:list");
    this.providers = await this.read("inf:auth:providers");
  }
}

type Home = Awaited<ReturnType<typeof startPhoneHome>>;

async function startHome(): Promise<Home> {
  vi.stubEnv("PI_OFFLINE", "1");
  for (const name of ["INFINITARY_CONNECTION_LOOPBACK_PORT", "INFINITARY_DNS_SD"])
    vi.stubEnv(name, process.env[name]);
  return startPhoneHome(scratchDir("infinitary-phone-sign-in-"), undefined, {
    subscriptions: true,
  });
}

async function control(home: Home, method: "GET" | "POST", command: string) {
  const answer = await fetch(`${home.url}/${command}`, { method });
  const body = (await answer.json()) as Record<string, unknown>;
  expect(answer.status, JSON.stringify(body)).toBe(200);
  return body;
}

describe("a phone finishes each provider's sign-in", () => {
  let home: Home;
  let aws: Awaited<ReturnType<typeof startBedrockStandIn>>;

  beforeAll(async () => {
    aws = await startBedrockStandIn();
    vi.stubEnv("INFINITARY_BEDROCK_TEST_URL", aws.url);
    // The profile the AWS SDK reads is this file's own, never the one of whoever runs it.
    const profiles = scratchDir("infinitary-phone-aws-");
    installBedrockProfile(profiles);
    vi.stubEnv("AWS_SHARED_CREDENTIALS_FILE", join(profiles, ".aws", "credentials"));
    vi.stubEnv("AWS_CONFIG_FILE", join(profiles, ".aws", "config"));
    home = await startHome();
  }, 60_000);
  afterAll(async () => {
    await home?.close();
    await aws?.close();
    vi.unstubAllEnvs();
  });

  const connected = async () =>
    ((await control(home, "GET", "sign-ins-state")).accounts as AccountView[]).map(
      ({ providerId }) => providerId,
    );
  const asPhone = (work: (phone: Phone) => Promise<void>) =>
    home.asPhone((ask) => work(new Phone(ask)));

  it("signs in to Kimi Code with the code it shows", () =>
    asPhone(async (phone) => {
      await phone.happen({ type: "connect", providerId: "kimi-coding" } as never);
      expect((await phone.until((step) => step.code)).code).toBe("KIMI-5582");
      await phone.press("copy-open");
      expect(phone.opened).toEqual(["https://www.kimi.com/code/device?user_code=KIMI-5582"]);
      await control(home, "POST", "sign-ins-approve");
      await phone.until((step) => step.id.startsWith("connected"));
      expect(await connected()).toContain("kimi-coding");
    }));

  it("signs in to Copilot at the GitHub Enterprise address typed first", () =>
    asPhone(async (phone) => {
      await phone.happen({ type: "connect", providerId: "github-copilot" } as never);
      expect(phone.step.choices.map(({ id }) => id)).toEqual(["github", "enterprise"]);
      await phone.press("enterprise");
      await phone.type("not an address");
      expect(phone.step.problem).toBe(m.settingsPhoneConnectCopilotBadAddress());
      await phone.type(`https://${PHONE_ENTERPRISE}`);
      const step = await phone.until((shown) => shown.code);
      expect(step.code).toBe("WDJB-3391");
      expect(step.lines).toContain(m.accountsCodeStepEnter({ site: PHONE_ENTERPRISE }));
      await control(home, "POST", "sign-ins-approve");
      await phone.until((shown) => shown.id.startsWith("connected"));
      expect(await connected()).toContain("github-copilot");
    }));

  it("connects OpenCode Go with a typed key that only the home keeps", () =>
    asPhone(async (phone) => {
      await phone.happen({ type: "connect", providerId: "opencode-go" } as never);
      expect((await phone.until((step) => step.field)).field).toMatchObject({ secret: true });
      await phone.type(KEYS.opencode);
      await phone.until((step) => step.id.startsWith("connected"));
      expect(await connected()).toContain("opencode-go");
      expect(JSON.stringify(phone.seen)).not.toContain(KEYS.opencode);
    }));

  it("connects Amazon Bedrock with a key and its region", () =>
    asPhone(async (phone) => {
      await phone.happen({ type: "connect", providerId: "amazon-bedrock" } as never);
      await phone.until((step) => step.choices.some(({ id }) => id === "option:key"));
      await phone.press("option:key");
      expect((await phone.until((step) => step.field)).field).toMatchObject({ secret: false });
      await phone.type("us-west-2");
      await phone.until((step) => step.choices.some(({ id }) => id === "option:aws"));
      await phone.press("option:aws");
      expect((await phone.until((step) => step.field)).field).toMatchObject({ secret: true });
      await phone.type(BEDROCK_KEY);
      await phone.until((step) => step.id.startsWith("connected"));
      expect(await connected()).toContain("amazon-bedrock");
      expect(JSON.stringify(phone.seen)).not.toContain(BEDROCK_KEY);
    }));

  it("connects Amazon Bedrock with a profile kept on the home", () =>
    asPhone(async (phone) => {
      const before = (await connected()).length;
      await phone.happen({ type: "connect", providerId: "amazon-bedrock" } as never);
      await phone.until((step) => step.choices.some(({ id }) => id === "option:profile"));
      await phone.press("option:profile");
      await phone.until((step) => step.field);
      await phone.type("us-west-2");
      await phone.until((step) => step.choices.some(({ id }) => id === "option:aws"));
      await phone.press("option:aws");
      expect((await phone.until((step) => step.field)).field).toMatchObject({ secret: false });
      await phone.type(BEDROCK_PROFILE);
      await phone.until((step) => step.id.startsWith("connected"));
      expect(await connected()).toHaveLength(before + 1);
    }));

  it("says when Claude Code would not install or Claude refused the code, and goes on from both", () =>
    asPhone(async (phone) => {
      await phone.happen({ type: "connect", providerId: "anthropic-claude" } as never);
      await control(home, "POST", "sign-ins-install-fails");
      await phone.press("install");
      expect(phone.step.problem).toBe(m.accountsInstallFailed());
      await control(home, "POST", "sign-ins-install-works");
      await phone.press("install");
      await phone.until((step) => step.buttons.some(({ id }) => id === "go"));
      await phone.press("go");
      await phone.until((step) => step.field);
      await phone.type(KEYS.wrongCode);
      expect((await phone.until((step) => step.id.startsWith("ended"))).problem).toBeTruthy();
      expect(await connected()).not.toContain("anthropic-claude");
      await phone.press("retry");
      await phone.until((step) => step.field);
      await phone.type(PHONE_CLAUDE_CODE);
      await phone.until((step) => step.id.startsWith("connected"));
      expect(await connected()).toContain("anthropic-claude");
      expect(JSON.stringify(phone.seen)).not.toContain(PHONE_CLAUDE_CODE);
    }));
});

it("offers another connected subscription when the first mate's own sign-in lapses in a turn", async () => {
  const home = await startHome();
  try {
    await home.asPhone(async (ask) => {
      const phone = new Phone(ask);
      await phone.happen({ type: "connect", providerId: "openai-codex" } as never);
      await phone.until((step) => step.code);
      await control(home, "POST", "sign-ins-approve");
      await phone.until((step) => step.id.startsWith("connected"));
      await phone.happen({ type: "connect", providerId: "openrouter" } as never);
      await phone.until((step) => step.field);
      await phone.type("invented-openrouter-key");
      await phone.until((step) => step.id.startsWith("connected"));

      const { account, card } = await control(home, "POST", "sign-ins-lapse");
      const cards = await phone.read<Pick<Card, "id" | "actions">[]>("inf:cards:list");
      // OpenRouter's key has no allowance reading, and is offered all the same.
      expect(cards.find(({ id }) => id === card)?.actions.map(({ effect }) => effect)).toEqual([
        { kind: "host", op: "move-flagship", arg: "openrouter" },
        { kind: "host", op: "restore-account", arg: account },
      ]);
      await phone.happen({ type: "again", account } as never);
      await phone.until((step) => step.code);
      await control(home, "POST", "sign-ins-approve");
      await phone.until((step) => step.id.startsWith("connected"));
      const held = (await control(home, "GET", "sign-ins-state")).accounts as AccountView[];
      expect(held.map(({ providerId }) => providerId)).toEqual(["openai-codex", "openrouter"]);
    });
  } finally {
    await home.close();
    vi.unstubAllEnvs();
  }
}, 25_000);

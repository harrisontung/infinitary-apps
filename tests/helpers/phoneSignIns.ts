import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Core } from "@core/index";
import { AntigravityAuthBackend } from "../../src/core/antigravity/antigravityAuth";
import { ClaudeAuthBackend } from "../../src/core/claude/claudeAuth";
import { NoLoginSessionError } from "../../src/core/claude/loginSession";
import type { AuthInteractionBridge } from "../../src/core/pi/piAuth";
import { restoreAccountEffect } from "../../src/shared/credentialHealth";

/**
 * The phone's subscriptions parts: a computer with no subscription yet, whose
 * providers are stand-ins answered in this process. Codex, Grok, Kimi Code and
 * Copilot run Pi's own code sign-ins against `fetch` as patched here, Claude runs
 * the real sign-in against a stand-in client this file writes, and every other
 * host, and every socket to one, is refused, so nobody signs in to anything real
 * and nothing leaves this computer.
 * Antigravity's program always reads as missing, whatever this computer has.
 */

/** The one code the stand-in Claude client takes. */
export const PHONE_CLAUDE_CODE = "phone-claude-code#state";
const GROK = { seconds: 600, page: "https://accounts.x.ai/device" };
const CODES = { codex: "PHNE-4821", grok: "WXYZ-7731", kimi: "KIMI-5582", copilot: "WDJB-3391" };
/** The one GitHub Enterprise address the stand-in answers for. */
export const PHONE_ENTERPRISE = "phone-tests.ghe.com";

type Answer = "waiting" | "approved" | "expired" | "refused";

const jwt = (claims: Record<string, unknown>) =>
  [{ alg: "none" }, claims]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .concat("sig")
    .join(".");

const CLAUDE_CLIENT = `#!/bin/sh
dir="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
case "$1 $2" in
"--version "*) echo "99.0.0 (Claude Code)" ;;
"auth login")
  echo "If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?stub=1"
  read -r code
  [ "$code" = "${PHONE_CLAUDE_CODE}" ] || { echo "That code did not work." >&2; exit 1; }
  mkdir -p "$dir"
  printf '%s' '{"claudeAiOauth":{"accessToken":"invented-claude","subscriptionType":"max","expiresAt":4102444800000}}' > "$dir/.credentials.json"
  printf '%s' '{"oauthAccount":{"emailAddress":"ada@example.com","accountUuid":"invented"}}' > "$dir/.claude.json"
  ;;
"auth logout") rm -f "$dir/.credentials.json" "$dir/.claude.json" ;;
"auth status")
  if [ -f "$dir/.credentials.json" ]; then echo '{"loggedIn":true,"authMethod":"claude.ai"}'
  else echo '{"loggedIn":false}'; fi
  ;;
*) exit 1 ;;
esac
`;

/** A person's answers to a code sign-in, whose code `approve` takes at once. */
const codeSignIn = (approve: () => void): AuthInteractionBridge => ({
  prompt: async ({ options }) => options?.find(({ id }) => /device/i.test(id))?.id ?? "",
  notify: ({ kind }) => {
    if (kind === "device_code") approve();
  },
  openExternal: async () => {},
});

const antigravity = AntigravityAuthBackend.prototype as unknown as { installed(): boolean };

/** Set before the core starts, since it reads where Claude's client is as it does. */
export function standInSignIns(root: string) {
  const client = join(root, "claude-client", "claude");
  const before = {
    fetch: globalThis.fetch,
    socket: globalThis.WebSocket,
    client: process.env.INFINITARY_CLAUDE_CLI,
    login: ClaudeAuthBackend.prototype.login,
    antigravity: antigravity.installed,
  };
  process.env.INFINITARY_CLAUDE_CLI = client;
  let answer: Answer = "waiting";
  let nobodyLoggedIn = false;
  let installs = true;
  /** Codex refuses the sign-in it gave, until the next one. */
  let lapsed = false;
  /** Grok's next code alone: how long it lasts, and the page it is typed on. */
  let next = GROK;
  let codes = 0;
  const json = (status: number, value: unknown) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { "content-type": "application/json" },
    });
  const pendingAs = {
    waiting: "authorization_pending",
    expired: "expired_token",
    refused: "access_denied",
  };
  const tokens = () => ({
    access_token: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: `phone-${codes}` } }),
    refresh_token: "invented-refresh",
    expires_in: 30 * 24 * 3600,
  });
  const local = (url: URL) => ["127.0.0.1", "localhost"].includes(url.hostname);
  globalThis.WebSocket = class extends before.socket {
    constructor(url: string | URL, protocols?: string | string[]) {
      if (!local(new URL(url)))
        throw new Error("The phone test home opens no socket to a provider");
      super(url, protocols);
    }
  };
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (local(url)) return before.fetch(input, init);
    switch (url.origin + url.pathname) {
      case "https://auth.openai.com/api/accounts/deviceauth/usercode":
        answer = "waiting";
        codes += 1;
        return json(200, { device_auth_id: "phone", user_code: CODES.codex, interval: 1 });
      case "https://auth.openai.com/api/accounts/deviceauth/token":
        if (answer === "waiting") return json(403, {});
        return answer === "approved"
          ? json(200, { authorization_code: "invented", code_verifier: "invented" })
          : json(400, { error: answer === "expired" ? "expired_token" : "access_denied" });
      case "https://auth.openai.com/oauth/token":
        if (lapsed && new URLSearchParams(String(init?.body)).get("grant_type") === "refresh_token")
          return json(400, { error: "invalid_grant" });
        lapsed = false;
        return json(200, tokens());
      case "https://chatgpt.com/backend-api/codex/responses":
        return lapsed ? json(401, { detail: "Unauthorized" }) : json(404, {});
      case "https://auth.kimi.com/api/oauth/device_authorization":
        answer = "waiting";
        codes += 1;
        return json(200, {
          device_code: "phone",
          user_code: CODES.kimi,
          verification_uri: "https://www.kimi.com/code/device",
          verification_uri_complete: `https://www.kimi.com/code/device?user_code=${CODES.kimi}`,
          expires_in: 600,
          interval: 1,
        });
      case `https://${PHONE_ENTERPRISE}/login/device/code`:
        answer = "waiting";
        codes += 1;
        return json(200, {
          device_code: "phone",
          user_code: CODES.copilot,
          verification_uri: `https://${PHONE_ENTERPRISE}/login/device`,
          expires_in: 900,
          interval: 1,
        });
      case `https://${PHONE_ENTERPRISE}/login/oauth/access_token`:
        return json(
          200,
          answer === "approved"
            ? { access_token: "invented-github" }
            : { error: pendingAs[answer], error_description: "Invented" },
        );
      case `https://api.${PHONE_ENTERPRISE}/copilot_internal/v2/token`:
        return json(200, { token: "invented-copilot", expires_at: 4102444800 });
      case `https://copilot-api.${PHONE_ENTERPRISE}/models`:
        return json(200, { data: [] });
      case "https://auth.x.ai/oauth2/device/code":
        answer = "waiting";
        codes += 1;
        {
          const { seconds, page } = next;
          next = GROK;
          return json(200, {
            device_code: "phone",
            user_code: CODES.grok,
            verification_uri: page,
            expires_in: seconds,
            interval: 1,
          });
        }
      case "https://auth.x.ai/oauth2/token":
      case "https://auth.kimi.com/api/oauth/token":
        if (answer === "approved") return json(200, tokens());
        return json(400, { error: pendingAs[answer] });
    }
    return json(404, {});
  }) as typeof fetch;
  ClaudeAuthBackend.prototype.login = function (request) {
    return nobodyLoggedIn
      ? Promise.reject(new NoLoginSessionError())
      : before.login.call(this, request);
  };
  antigravity.installed = () => false;

  /** The sign-in requests the computer heard, in order: what each phone asked for, never a typed answer. */
  const asked: string[] = [];
  const answers: Record<string, () => void> = {
    "sign-ins-approve": () => (answer = "approved"),
    "sign-ins-expire": () => (answer = "expired"),
    "sign-ins-refuse": () => (answer = "refused"),
    "sign-ins-short-code": () => (next = { ...GROK, seconds: 5 }),
    // Nothing answers there, so a phone that opens it asks nothing of a real provider.
    "sign-ins-local-page": () => (next = { ...GROK, page: "https://127.0.0.1:1/device" }),
    "sign-ins-nobody-logged-in": () => (nobodyLoggedIn = true),
    "sign-ins-logged-in": () => (nobodyLoggedIn = false),
    "sign-ins-install-fails": () => (installs = false),
    "sign-ins-install-works": () => (installs = true),
  };
  return {
    heard: (channel: string): void => {
      if (
        ["inf:accounts:add", "inf:accounts:sign-in", "inf:accounts:remove"].includes(channel) ||
        channel === "inf:auth:cancel"
      )
        asked.push(channel);
    },
    /** Claude Code's own installer, in place of the vendor's: it writes the stand-in client. */
    installs: (core: Core): void => {
      const { clients } = core.services.computerPort.at(null).signIns;
      clients.install = async (which) => {
        if (which !== "claude" || !installs) return false;
        mkdirSync(dirname(client), { recursive: true });
        writeFileSync(client, CLAUDE_CLIENT);
        chmodSync(client, 0o755);
        return true;
      };
      clients.missing = async () => (existsSync(client) ? [] : ["claude"]);
    },
    command: async (core: Core, asks: string): Promise<unknown> => {
      const [method, command = ""] = asks.split(" ");
      if (method === "POST" && answers[command]) {
        answers[command]();
        return { ok: true };
      }
      if (asks === "GET sign-ins-state") {
        const accounts = await core.dispatch("inf:accounts:list", []);
        return {
          asked: [...asked],
          accounts: accounts.map(({ id, providerId, label, enabled, connected }) => ({
            id,
            providerId,
            label,
            enabled,
            connected,
          })),
        };
      }
      // The computer connects Codex itself, for a part that starts with one subscription.
      if (asks === "POST sign-ins-codex") {
        await core.services.computerPort.at(null).signIns.add(
          "openai-codex",
          "oauth",
          {},
          {
            stoppable: (run) => run(codeSignIn(() => (answer = "approved"))),
            claudeSignInEnded: () => {},
          },
        );
        return { ok: true };
      }
      // Codex refuses its sign-in from here on, and the first mate meets that in a turn of its own.
      if (asks === "POST sign-ins-lapse") {
        const lapsing = (await core.dispatch("inf:accounts:list", [])).find(
          ({ providerId }) => providerId === "openai-codex",
        );
        if (!lapsing) throw new Error("Connect Codex first");
        lapsed = true;
        await core.dispatch("inf:converse", ["Is anything waiting on me?"]);
        const signIn = JSON.stringify(restoreAccountEffect(lapsing.id));
        const given = Date.now() + 15_000;
        for (;;) {
          const cards = await core.dispatch("inf:cards:list", []);
          const said = cards.find(({ actions }) =>
            actions.some(({ effect }) => JSON.stringify(effect) === signIn),
          );
          if (said) return { account: lapsing.id, label: lapsing.label, card: said.id };
          if (Date.now() > given) throw new Error("The first mate never said its sign-in lapsed");
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      return undefined;
    },
    close: (): void => {
      globalThis.fetch = before.fetch;
      globalThis.WebSocket = before.socket;
      ClaudeAuthBackend.prototype.login = before.login;
      antigravity.installed = before.antigravity;
      if (before.client === undefined) delete process.env.INFINITARY_CLAUDE_CLI;
      else process.env.INFINITARY_CLAUDE_CLI = before.client;
    },
  };
}

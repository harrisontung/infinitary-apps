import type { AccountView } from "@shared/accounts";
import {
  ANTIGRAVITY_PROVIDER_ID,
  ANTIGRAVITY_SIGN_IN_WORDS,
  antigravityMissingText,
} from "@shared/antigravity";
import type { SetupClient } from "@shared/clientSetup";
import { hereAs } from "@shared/deviceNames";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  API_KEY_LABEL,
  CLAUDE_PROVIDER_ID,
  CODEX_PROVIDER_ID,
  catalogEntry,
  catalogServesRole,
  githubEnterpriseHost,
  type ProviderView,
} from "@shared/providers";
import {
  type DeviceSignIns,
  type NamedSignInFlow,
  returnsToLoopback,
  signInPlace,
  wordedPlace,
} from "@shared/signIns";

/**
 * Connecting, renewing and managing subscriptions from a phone (docs/ios.md,
 * "Subscriptions from the phone"): one pure step, `signInPage`, from what
 * was and what happened to what is, what to draw and what to do. Both phone
 * apps run it and draw its step, so neither holds a rule or a sentence of
 * its own.
 *
 * Two rules live here and in what the apps do with `confirm` and `answer`:
 *
 * - a request to add, renew or remove a sign-in leaves only as the one
 *   `send` that follows the owner's yes to that one request;
 * - what is typed never enters this script. A field that asks for the
 *   sign-in's answer names the one sign-in and prompt it is for, and the
 *   app sends the typed words there and nowhere else.
 */

export type PhoneSignInFacts = {
  home: string;
  /** The home lists `named-sign-ins`. */
  takes: boolean;
  /** This phone may change things on the home. */
  canChange: boolean;
  /** The home answers now. */
  reached: boolean;
  accounts: AccountView[];
  providers: ProviderView[];
  devices: DeviceSignIns[];
};

type Request = { channel: string; args: unknown[] };

/** What a request to add, renew or remove would do, held until its owner says yes to it. */
type Pending = { id: string; reason: string; request: Request; does: "start" | "remove" };

type At =
  | "closed"
  | "choose"
  | "warning"
  | "missing"
  | "install"
  | "enterprise"
  | "flow"
  | "manage"
  | "rename"
  | "remove"
  | "ended"
  | "connected";

export type PhoneSignInState = {
  at: At;
  /** The computer that runs work this is about; absent, the home. */
  deviceId?: string;
  providerId?: string;
  /** The account signing in again, or managed. */
  accountId?: string;
  /** Every provider shows, not only the leading ones. */
  more?: boolean;
  pending?: Pending;
  /** The host a new Copilot account signs in to; null is github.com. */
  enterpriseHost?: string | null;
  signInId?: string;
  flow?: NamedSignInFlow;
  /** The prompt this phone answered by itself, so it does once. */
  chose?: string;
  /** The prompt whose typed answer is on its way. */
  sending?: string;
  installing?: boolean;
  /** Programs the computer lacks, by the last answer. */
  lacks?: SetupClient[];
  /** A rename, pause or removal on its way. */
  working?: string;
  problem?: string;
  /** Sign-ins stopped here whose stop the home has not confirmed. */
  cancels: string[];
};

export type PhoneSignInEvent = {
  /** A name the app makes at random for each event: the sign-in it starts, or the ask it makes. */
  fresh: string;
} & (
  | { type: "connect"; deviceId?: string; providerId?: string }
  | { type: "manage"; accountId: string; deviceId?: string }
  /** A card's Sign in, by the account's key across computers (`id` or `id@computer`). */
  | { type: "again"; account: string }
  | { type: "press"; id: string }
  /** What a field without `answer` holds: an address or a name, never a sign-in's answer. */
  | { type: "typed"; value: string }
  | { type: "confirmed"; id: string; answer: "yes" | "no" | "no-lock" }
  /** A `send` came back, or failed; `away` when the home did not answer. */
  | { type: "sent"; id: string; ok: boolean; value?: unknown; error?: string; away?: boolean }
  /** The typed answer went to the sign-in its field named, or did not. */
  | { type: "answered"; promptId: string; ok: boolean; error?: string; away?: boolean }
  | { type: "flow"; flow: NamedSignInFlow }
  /** The home answers again, the app is back in front, or its accounts changed. */
  | { type: "reached" }
  | { type: "look" }
  | { type: "closed" }
);

export type PhoneSignInEffect =
  | { do: "confirm"; id: string; reason: string }
  | ({ do: "send"; id: string } & Request)
  | { do: "open"; url: string }
  | { do: "copy"; text: string }
  /** Read the accounts and providers again. */
  | { do: "refresh" }
  | { do: "close" };

export type PhoneSignInStep = {
  /** Stable while the step asks the same thing, so a draft dies with it. */
  id: string;
  title: string;
  lines: string[];
  problem?: string;
  /** A code to type on the provider's page. */
  code?: string;
  /** A line to run on the computer. */
  command?: string;
  choices: { id: string; label: string; note?: string }[];
  field?: {
    label: string;
    placeholder?: string;
    value?: string;
    secret: boolean;
    send: string;
    sending: boolean;
    /** Where the typed words go, and only there; absent, they come back as `typed`. */
    answer?: { signInId: string; promptId: string };
  };
  links: { label: string; url: string }[];
  buttons: { id: string; label: string; tone: "primary" | "plain" | "danger"; busy?: boolean }[];
  waiting?: string;
  foot?: string;
};

export type PhoneSignInInput = {
  state: PhoneSignInState | null;
  event: PhoneSignInEvent;
  facts: PhoneSignInFacts;
};

export type PhoneSignInOutput = {
  state: PhoneSignInState;
  /** Nothing to draw: the sheet is down. */
  step: PhoneSignInStep | null;
  effects: PhoneSignInEffect[];
};

const LEADING = 3;
/** The leading three on a phone, as the plan drew them; the rest keep the catalog's order. */
const LEADS = [CODEX_PROVIDER_ID, CLAUDE_PROVIDER_ID, "xai"];
const COPILOT = "github-copilot";
const GITHUB = "github.com"; // i18n-exempt: an address
const DEVICE_CODE = "device_code";

export function signInPage({ state, event, facts }: PhoneSignInInput): PhoneSignInOutput {
  const from: PhoneSignInState = state ?? { at: "closed", cancels: [] };
  const effects: PhoneSignInEffect[] = [];
  const next = settle(turn(from, event, facts, effects), facts);
  return { state: next, step: draw(next, facts), effects };
}

/* What happened */

function turn(
  state: PhoneSignInState,
  event: PhoneSignInEvent,
  facts: PhoneSignInFacts,
  effects: PhoneSignInEffect[],
): PhoneSignInState {
  switch (event.type) {
    case "connect": {
      const opened = open(stopped(state, effects), { at: "choose" }, event.deviceId, effects);
      return event.providerId
        ? choose(opened, event.providerId, event.fresh, facts, effects)
        : opened;
    }
    case "manage":
      return open(
        stopped(state, effects),
        { at: "manage", accountId: event.accountId },
        event.deviceId,
        effects,
      );
    case "again": {
      const { accountId, deviceId } = accountOn(event.account);
      const opened = open(stopped(state, effects), { at: "manage", accountId }, deviceId, effects);
      return again(opened, event.fresh, facts, effects);
    }
    case "press":
      return press(state, event.id, event.fresh, facts, effects);
    case "typed":
      return typed(state, event.value, event.fresh, facts, effects);
    case "confirmed":
      return confirmed(state, event, effects);
    case "sent":
      return sent(state, event, facts, effects);
    case "answered": {
      // The next step, once the home says it, takes a sent answer's place.
      if (event.ok || !state.signInId || state.flow?.prompt?.promptId !== event.promptId)
        return without(state, "problem");
      read(state.signInId, effects);
      return {
        ...state,
        ...problem(
          event.away ? m.settingsPhoneConnectNotSent({ computer: facts.home }) : event.error,
        ),
      };
    }
    case "flow":
      return hear(state, event.flow, effects);
    case "reached": {
      for (const id of state.cancels) cancel(id, effects);
      if (state.at === "flow" && state.signInId) read(state.signInId, effects);
      // Asked again, the computer joins the install that runs there or says how it stands.
      if (state.installing) install(state, effects);
      else if (state.at === "install") lookForClients(state, effects);
      if (state.at !== "closed") effects.push({ do: "refresh" });
      return state;
    }
    case "look":
      return state;
    case "closed":
      return { at: "closed", cancels: stopped(state, effects).cancels };
  }
}

function press(
  state: PhoneSignInState,
  id: string,
  fresh: string,
  facts: PhoneSignInFacts,
  effects: PhoneSignInEffect[],
): PhoneSignInState {
  const clear = without(state, "problem");
  const flow = state.flow;
  // One request waits for its owner's yes at a time; a press meanwhile only takes it back.
  if (state.pending && id !== "cancel" && id !== "close") return state;
  switch (id) {
    case "more":
      return { ...clear, more: true };
    case "close":
    case "done":
      effects.push({ do: "close" });
      return { at: "closed", cancels: stopped(state, effects).cancels };
    case "cancel": {
      const next = stopped(clear, effects);
      return next.accountId
        ? { ...next, at: "manage" }
        : { ...without(next, "providerId"), at: "choose" };
    }
    case "another":
      return open(stopped(state, effects), { at: "choose" }, state.deviceId, effects);
    case "again":
      return again(clear, fresh, facts, effects);
    case "retry":
      return state.accountId
        ? again(clear, fresh, facts, effects)
        : start(clear, fresh, facts, effects);
    case "go":
      return start(clear, fresh, facts, effects);
    case "look":
      effects.push({ do: "refresh" });
      lookForClients(state, effects);
      return clear;
    case "install":
      if (state.installing) return state;
      install(state, effects);
      return { ...clear, installing: true };
    case "open": {
      if (state.at === "flow" && flow?.link) effects.push({ do: "open", url: flow.link });
      return clear;
    }
    case "copy":
      if (state.at === "flow" && flow?.code) effects.push({ do: "copy", text: flow.code.userCode });
      return clear;
    case "copy-open":
      if (state.at === "flow" && flow?.code) {
        effects.push({ do: "copy", text: flow.code.userCode });
        if (flow.link) effects.push({ do: "open", url: flow.link });
      }
      return clear;
    case "copy-command": {
      const command = provider(state, facts)?.unavailable?.command;
      if (state.at === "missing" && command) effects.push({ do: "copy", text: command });
      return clear;
    }
    case "github":
      return state.at === "enterprise"
        ? start({ ...clear, enterpriseHost: null }, fresh, facts, effects)
        : state;
    case "enterprise":
      return state.at === "enterprise" ? { ...clear, enterpriseHost: "" } : state;
    case "rename":
      return { ...clear, at: "rename" };
    case "pause":
    case "resume":
      if (state.working || !state.accountId) return state;
      send(
        id,
        "inf:accounts:set-enabled",
        [state.accountId, id === "resume", ...on(state)],
        effects,
      );
      return { ...clear, working: id };
    case "remove":
      return { ...clear, at: "remove" };
    case "remove-yes": {
      const account = accountOf(state, facts);
      if (state.at !== "remove" || !account || state.working) return state;
      return ask(
        clear,
        {
          id: fresh,
          reason: m.settingsPhoneConnectReasonRemove({
            account: account.label,
            computer: placeOf(state, facts),
          }),
          request: { channel: "inf:accounts:remove", args: [account.id, ...on(state)] },
          does: "remove",
        },
        effects,
      );
    }
  }
  if (id.startsWith("provider:"))
    return choose(clear, id.slice("provider:".length), fresh, facts, effects);
  if (id.startsWith("option:") && state.at === "flow" && flow?.prompt?.kind === "select") {
    const option = id.slice("option:".length);
    if (state.sending || !flow.prompt.options?.some((entry) => entry.id === option)) return state;
    return pick(clear, flow, option, effects);
  }
  return state;
}

function choose(
  state: PhoneSignInState,
  providerId: string,
  fresh: string,
  facts: PhoneSignInFacts,
  effects: PhoneSignInEffect[],
): PhoneSignInState {
  if (!canStart(facts)) return state;
  const chosen: PhoneSignInState = { ...state, providerId };
  const found = provider(chosen, facts);
  if (!found) return state;
  if (providerId === CLAUDE_PROVIDER_ID && lacksClaude(chosen, found))
    return { ...chosen, at: "install" };
  if (found.authTypes.length === 0) return { ...chosen, at: "missing" };
  if (catalogEntry(providerId)?.signInWarning) return { ...chosen, at: "warning" };
  if (catalogEntry(providerId)?.codeSignIn?.enterprise)
    return { ...without(chosen, "enterpriseHost"), at: "enterprise" };
  return start(chosen, fresh, facts, effects);
}

function typed(
  state: PhoneSignInState,
  value: string,
  fresh: string,
  facts: PhoneSignInFacts,
  effects: PhoneSignInEffect[],
): PhoneSignInState {
  if (state.pending) return state;
  if (state.at === "enterprise") {
    const host = githubEnterpriseHost(value);
    return host
      ? start({ ...without(state, "problem"), enterpriseHost: host }, fresh, facts, effects)
      : { ...state, enterpriseHost: value, ...problem(m.settingsPhoneConnectCopilotBadAddress()) };
  }
  if (state.at === "rename" && state.accountId && !state.working) {
    const label = value.trim();
    if (!label) return state;
    send("rename", "inf:accounts:rename", [state.accountId, label, ...on(state)], effects);
    return { ...without(state, "problem"), working: "rename" };
  }
  return state;
}

/* The owner's yes */

function start(
  state: PhoneSignInState,
  fresh: string,
  facts: PhoneSignInFacts,
  effects: PhoneSignInEffect[],
): PhoneSignInState {
  const { providerId } = state;
  if (!providerId || !canStart(facts)) return state;
  return ask(
    state,
    {
      id: fresh,
      reason: m.settingsPhoneConnectReasonConnect({
        provider: nameOf(state, facts),
        computer: placeOf(state, facts),
      }),
      request: {
        channel: "inf:accounts:add",
        args: [
          providerId,
          keyOnly(providerId) ? "api_key" : "oauth",
          {
            signInId: fresh,
            deviceId: state.deviceId,
            ...(state.enterpriseHost ? { enterpriseHost: state.enterpriseHost } : {}),
          },
        ],
      },
      does: "start",
    },
    effects,
  );
}

function again(
  state: PhoneSignInState,
  fresh: string,
  facts: PhoneSignInFacts,
  effects: PhoneSignInEffect[],
): PhoneSignInState {
  const account = accountOf(state, facts);
  if (!account || !canStart(facts)) return state;
  const chosen = { ...state, providerId: account.providerId };
  // A custom connection signs in to nothing: its address and key are changed at a computer.
  if (!catalogEntry(account.providerId))
    return {
      ...state,
      ...problem(m.settingsPhoneConnectDoThere({ computer: placeOf(state, facts) })),
    };
  const found = provider(chosen, facts);
  if (found && account.providerId === CLAUDE_PROVIDER_ID && lacksClaude(chosen, found))
    return { ...chosen, at: "install" };
  if (found?.authTypes.length === 0) return { ...chosen, at: "missing" };
  return ask(
    chosen,
    {
      id: fresh,
      reason: m.settingsPhoneConnectReasonAgain({
        account: account.label,
        computer: placeOf(state, facts),
      }),
      request: {
        channel: "inf:accounts:sign-in",
        args: [account.id, { signInId: fresh, deviceId: state.deviceId }],
      },
      does: "start",
    },
    effects,
  );
}

function ask(
  state: PhoneSignInState,
  pending: Pending,
  effects: PhoneSignInEffect[],
): PhoneSignInState {
  effects.push({ do: "confirm", id: pending.id, reason: pending.reason });
  return { ...state, pending };
}

/** The one place a request to add, renew or remove leaves from: its own yes, once. */
function confirmed(
  state: PhoneSignInState,
  event: Extract<PhoneSignInEvent, { type: "confirmed" }>,
  effects: PhoneSignInEffect[],
): PhoneSignInState {
  const { pending } = state;
  if (!pending || pending.id !== event.id) return state;
  const rest = without(state, "pending");
  if (event.answer !== "yes")
    return {
      ...rest,
      ...problem(
        event.answer === "no"
          ? m.settingsPhoneConnectNotConfirmed()
          : m.settingsPhoneConnectNoLock(),
      ),
    };
  effects.push({ do: "send", id: pending.id, ...pending.request });
  if (pending.does === "remove") return { ...rest, working: pending.id };
  return {
    ...without(rest, "flow", "chose", "sending", "problem"),
    at: "flow",
    signInId: pending.id,
  };
}

/* The home's answers */

function sent(
  state: PhoneSignInState,
  event: Extract<PhoneSignInEvent, { type: "sent" }>,
  facts: PhoneSignInFacts,
  effects: PhoneSignInEffect[],
): PhoneSignInState {
  const { id, ok } = event;
  if (id.startsWith("cancel:"))
    return ok
      ? { ...state, cancels: state.cancels.filter((entry) => `cancel:${entry}` !== id) }
      : state;
  if (id.startsWith("read:")) {
    if (!ok || state.at !== "flow" || id !== `read:${state.signInId}`) return state;
    if (event.value) return hear(state, event.value as NamedSignInFlow, effects);
    // Gone with the run of the home it began in: whether it signed in shows in the accounts.
    effects.push({ do: "refresh" });
    return {
      ...ended(state),
      ...problem(m.settingsPhoneConnectStopped({ computer: placeOf(state, facts) })),
    };
  }
  if (id === "missing") {
    if (!ok || !Array.isArray(event.value)) return state;
    return { ...state, lacks: event.value as SetupClient[] };
  }
  if (id === "install") {
    // The install goes on there; `reached` asks after it.
    if (event.away || state.at === "closed") return state;
    lookForClients(state, effects);
    effects.push({ do: "refresh" });
    if (!state.installing) return state;
    const next = without(state, "installing");
    return ok && event.value === true ? next : { ...next, ...problem(m.accountsInstallFailed()) };
  }
  if (id.startsWith("pick:")) {
    if (ok || !state.signInId) return state;
    read(state.signInId, effects);
    return without(state, "sending");
  }
  const said = event.away ? m.settingsPhoneConnectNotSent({ computer: facts.home }) : event.error;
  if (id === state.signInId) {
    if (ok || state.at !== "flow") return state;
    // The request may have arrived though its answer did not: the sign-in is read by its name once the home answers.
    if (event.away) return state;
    return { ...ended(state), ...problem(said) };
  }
  if (state.working !== id) return state;
  const rest = without(state, "working");
  if (!ok) return { ...rest, ...problem(said) };
  effects.push({ do: "refresh" });
  if (id === "rename") return { ...rest, at: "manage" };
  if (id === "pause" || id === "resume") return rest;
  effects.push({ do: "close" });
  return { at: "closed", cancels: state.cancels };
}

/** One sign-in's newest standing; one this phone did not start, or an older step of it, changes nothing. */
function hear(
  state: PhoneSignInState,
  flow: NamedSignInFlow,
  effects: PhoneSignInEffect[],
): PhoneSignInState {
  if (state.at !== "flow" || flow.signInId !== state.signInId) return state;
  if (state.flow && state.flow.step >= flow.step) return state;
  const heard: PhoneSignInState = {
    ...(state.sending && state.sending !== flow.prompt?.promptId
      ? without(state, "sending", "problem")
      : state),
    flow,
  };
  if (flow.ended) {
    effects.push({ do: "refresh" });
    if (flow.ended.outcome === "signed-in")
      return { ...without(heard, "signInId", "sending", "problem"), at: "connected" };
    if (flow.ended.outcome === "cancelled")
      return {
        ...without(heard, "signInId", "sending", "flow", "problem"),
        at: heard.accountId ? "manage" : "choose",
      };
    return ended(heard);
  }
  const prompt = flow.prompt;
  // Codex asks for a browser or a code: a browser's return would reach the computer, never this phone.
  if (
    flow.providerId === CODEX_PROVIDER_ID &&
    prompt?.kind === "select" &&
    heard.chose !== prompt.promptId &&
    prompt.options?.some((option) => option.id === DEVICE_CODE)
  )
    return { ...pick(heard, flow, DEVICE_CODE, effects), chose: prompt.promptId };
  return heard;
}

function ended(state: PhoneSignInState): PhoneSignInState {
  return { ...without(state, "signInId", "sending"), at: "ended" };
}

/** Moves on by itself where the computer's own answer settled a step. */
function settle(state: PhoneSignInState, facts: PhoneSignInFacts): PhoneSignInState {
  const found = provider(state, facts);
  if (state.at === "install" && !state.installing && found && !lacksClaude(state, found))
    return { ...without(state, "problem"), at: "warning" };
  if (state.at === "missing" && found && found.authTypes.length > 0)
    return { ...without(state, "problem"), at: "warning" };
  return state;
}

/* Requests that need no yes */

function send(id: string, channel: string, args: unknown[], effects: PhoneSignInEffect[]): void {
  effects.push({ do: "send", id, channel, args });
}

function read(signInId: string, effects: PhoneSignInEffect[]): void {
  send(`read:${signInId}`, "inf:auth:flow", [signInId], effects);
}

function cancel(signInId: string, effects: PhoneSignInEffect[]): void {
  send(`cancel:${signInId}`, "inf:auth:cancel", [signInId], effects);
}

function pick(
  state: PhoneSignInState,
  flow: NamedSignInFlow,
  option: string,
  effects: PhoneSignInEffect[],
): PhoneSignInState {
  const promptId = flow.prompt?.promptId;
  if (!promptId) return state;
  send(`pick:${promptId}`, "inf:auth:prompt-reply", [promptId, option, flow.signInId], effects);
  return { ...state, sending: promptId };
}

function install(state: PhoneSignInState, effects: PhoneSignInEffect[]): void {
  send("install", "inf:auth:install-client", ["claude", ...on(state)], effects);
}

function lookForClients(state: PhoneSignInState, effects: PhoneSignInEffect[]): void {
  send("missing", "inf:auth:missing-clients", on(state), effects);
}

/** Leaves whatever runs: its sign-in is told to stop, again on each return until the home says it heard; an install is asked for no more. */
function stopped(state: PhoneSignInState, effects: PhoneSignInEffect[]): PhoneSignInState {
  const { signInId } = state;
  const rest = without(
    state,
    "pending",
    "signInId",
    "flow",
    "sending",
    "chose",
    "installing",
    "problem",
  );
  if (!signInId || state.at !== "flow") return rest;
  cancel(signInId, effects);
  return { ...rest, cancels: [...state.cancels, signInId] };
}

function open(
  state: PhoneSignInState,
  to: Pick<PhoneSignInState, "at" | "accountId">,
  deviceId: string | undefined,
  effects: PhoneSignInEffect[],
): PhoneSignInState {
  const next = { ...to, deviceId, cancels: state.cancels };
  lookForClients(next, effects);
  effects.push({ do: "refresh" });
  return next;
}

/* What the facts say */

function canStart(facts: PhoneSignInFacts): boolean {
  return facts.takes && facts.canChange;
}

function on(state: PhoneSignInState): string[] {
  return state.deviceId ? [state.deviceId] : [];
}

/** `accountKeyOn` read back: an account of a computer that runs work names it after an @. */
function accountOn(key: string): { accountId: string; deviceId?: string } {
  const at = key.lastIndexOf("@");
  return at > 0 && at < key.length - 1
    ? { accountId: key.slice(0, at), deviceId: key.slice(at + 1) }
    : { accountId: key };
}

/** Whether this would be the home's first account. */
function isFirst(state: PhoneSignInState, facts: PhoneSignInFacts): boolean {
  return !state.deviceId && facts.accounts.length === 0;
}

function deviceOf(state: PhoneSignInState, facts: PhoneSignInFacts): DeviceSignIns | undefined {
  return facts.devices.find((device) => device.deviceId === state.deviceId);
}

function providersOf(state: PhoneSignInState, facts: PhoneSignInFacts): readonly ProviderView[] {
  return state.deviceId ? (deviceOf(state, facts)?.signIns?.providers ?? []) : facts.providers;
}

function accountsOf(state: PhoneSignInState, facts: PhoneSignInFacts): readonly AccountView[] {
  return state.deviceId ? (deviceOf(state, facts)?.signIns?.accounts ?? []) : facts.accounts;
}

function accountOf(state: PhoneSignInState, facts: PhoneSignInFacts): AccountView | undefined {
  return accountsOf(state, facts).find((account) => account.id === state.accountId);
}

function provider(state: PhoneSignInState, facts: PhoneSignInFacts): ProviderView | undefined {
  return providersOf(state, facts).find((entry) => entry.id === state.providerId);
}

function nameOf(state: PhoneSignInState, facts: PhoneSignInFacts): string {
  const id = state.providerId ?? "";
  return provider(state, facts)?.name ?? catalogEntry(id)?.name ?? id;
}

/** The computer the sign-in is kept on, by its name. */
function placeOf(state: PhoneSignInState, facts: PhoneSignInFacts): string {
  const device = deviceOf(state, facts);
  return device ? wordedPlace(signInPlace(device)).who : facts.home;
}

function keyOnly(providerId: string): boolean {
  const entry = catalogEntry(providerId);
  return entry?.keySignIn !== undefined || entry?.tier === "key";
}

function lacksClaude(state: PhoneSignInState, found: ProviderView): boolean {
  if (found.unavailable?.comingSoon) return false;
  return state.lacks?.includes("claude") ?? found.authTypes.length === 0;
}

/** The providers a phone can finish: every one the computer offers, less a one-account provider already there. */
function offered(state: PhoneSignInState, facts: PhoneSignInFacts): ProviderView[] {
  const accounts = accountsOf(state, facts);
  const lead = (id: string) => {
    const at = LEADS.indexOf(id);
    return at < 0 ? LEADS.length : at;
  };
  return providersOf(state, facts)
    .filter((entry) => catalogEntry(entry.id) && !entry.unavailable?.comingSoon)
    .filter(
      (entry) => !entry.oneAccount || !accounts.some((account) => account.providerId === entry.id),
    )
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => lead(a.entry.id) - lead(b.entry.id) || a.index - b.index)
    .map(({ entry }) => entry);
}

function choices(
  providers: readonly ProviderView[],
  more: boolean | undefined,
): PhoneSignInStep["choices"] {
  const shown = more || providers.length <= LEADING + 1 ? providers : providers.slice(0, LEADING);
  const rest = providers.length - shown.length;
  return [
    ...shown.map((entry) => {
      const note = catalogServesRole(entry.id, "firstmate")
        ? entry.tier === "subscription"
          ? undefined
          : API_KEY_LABEL
        : m.accountsConnectCrewOnly();
      return { id: `provider:${entry.id}`, label: entry.name, ...(note ? { note } : {}) };
    }),
    ...(rest > 0 ? [{ id: "more", label: m.cardRevisionMore({ count: formatNumber(rest) }) }] : []),
  ];
}

/* What to draw */

function draw(state: PhoneSignInState, facts: PhoneSignInFacts): PhoneSignInStep | null {
  if (state.at === "closed") return null;
  const step = body(state, facts);
  return state.problem && !step.problem ? { ...step, problem: state.problem } : step;
}

function body(state: PhoneSignInState, facts: PhoneSignInFacts): PhoneSignInStep {
  const computer = placeOf(state, facts);
  const name = nameOf(state, facts);
  const base = (id: string, title: string): PhoneSignInStep => ({
    id: [id, state.deviceId, state.providerId, state.accountId].filter(Boolean).join(":"),
    title,
    lines: [],
    choices: [],
    links: [],
    buttons: [],
  });
  const plain = (id: string, label: string) => ({ id, label, tone: "plain" as const });
  const primary = (id: string, label: string, busy = false) => ({
    id,
    label,
    tone: "primary" as const,
    ...(busy ? { busy } : {}),
  });
  const cancelButton = plain("cancel", m.accountsConnectCancel());
  const busy = state.pending !== undefined;
  const title = m.accountsConnectProvider({ provider: name });
  if (!canStart(facts))
    return {
      ...base("off", m.settingsPhoneConnectAnother()),
      lines: [
        facts.takes
          ? m.settingsPhoneAccountsThere({ home: facts.home })
          : m.settingsPhoneConnectUpdate({ computer: facts.home }),
      ],
      buttons: [plain("close", m.settingsAddProjectClose())],
    };

  switch (state.at) {
    case "choose":
      return {
        ...base(
          "choose",
          isFirst(state, facts) ? m.shellGateTitle() : m.settingsPhoneConnectAnother(),
        ),
        lines: isFirst(state, facts) ? [m.settingsPhoneConnectNeedsOne({ computer })] : [],
        choices: choices(offered(state, facts), state.more),
        foot: m.settingsPhoneConnectStay({ computer }),
      };
    case "warning":
      return state.providerId === ANTIGRAVITY_PROVIDER_ID
        ? {
            ...base("warning", ANTIGRAVITY_SIGN_IN_WORDS.title),
            lines: [...ANTIGRAVITY_SIGN_IN_WORDS.sentencesAt(computer)],
            links: [...(catalogEntry(ANTIGRAVITY_PROVIDER_ID)?.signInWarning?.links ?? [])],
            buttons: [
              primary(state.accountId ? "again" : "go", ANTIGRAVITY_SIGN_IN_WORDS.go, busy),
              plain("cancel", ANTIGRAVITY_SIGN_IN_WORDS.notNow),
            ],
          }
        : {
            ...base("ready", title),
            lines: [m.accountsConnectClaudeOwnSubscription()],
            buttons: [
              primary(state.accountId ? "again" : "go", m.devicesJoinContinue(), busy),
              cancelButton,
            ],
            foot: m.settingsPhoneConnectKeeps({ computer }),
          };
    case "missing": {
      const unavailable = provider(state, facts)?.unavailable;
      const why =
        state.providerId === ANTIGRAVITY_PROVIDER_ID
          ? antigravityMissingText(computer, unavailable?.appFound)
          : hereAs(unavailable?.detail ?? m.settingsPhoneConnectGone({ computer }), computer);
      return {
        ...base("missing", title),
        lines: [
          why,
          ...(unavailable?.command ? [m.settingsPhoneConnectRunThere({ computer })] : []),
        ],
        ...(unavailable?.command ? { command: unavailable.command } : {}),
        links: unavailable?.link ? [unavailable.link] : [],
        buttons: [
          ...(unavailable?.command
            ? [plain("copy-command", m.settingsDevicesPanelCopyCommand())]
            : []),
          primary("look", m.shellGateFreshCheckAction()),
          plain("another", m.settingsPhoneConnectAnother()),
        ],
      };
    }
    case "install":
      return {
        ...base("install", m.accountsInstallClaude()),
        lines: [
          facts.reached
            ? m.settingsPhoneConnectInstallClaude({ computer })
            : m.settingsPhoneConnectOutOfReach({ computer: facts.home }),
        ],
        buttons: [
          primary("install", m.accountsInstallClaude(), state.installing === true),
          cancelButton,
        ],
        ...(state.installing ? { waiting: m.accountsInstalling() } : {}),
      };
    case "enterprise":
      return state.enterpriseHost === undefined || state.enterpriseHost === null
        ? {
            ...base("copilot", m.settingsPhoneConnectCopilotWhere()),
            choices: [
              { id: "github", label: GITHUB },
              { id: "enterprise", label: "GitHub Enterprise" }, // i18n-exempt: a product's own name
            ],
            buttons: [cancelButton],
          }
        : {
            ...base("copilot-address", title),
            field: {
              label: m.settingsPhoneConnectCopilotAddress(),
              placeholder: "company.ghe.com", // i18n-exempt: an example address
              value: state.enterpriseHost,
              secret: false,
              send: m.settingsPhoneConnectCopilotGetCode(),
              sending: busy,
            },
            buttons: [cancelButton],
          };
    case "flow":
      return flowStep(state, facts, { base, plain, primary, cancelButton, computer, name });
    case "ended": {
      const flow = state.flow;
      const expired = flow?.ended?.stop === "code-expired";
      const said =
        state.problem ??
        (expired
          ? m.settingsForgeCodeExpired()
          : flow?.ended?.error
            ? hereAs(flow.ended.error, computer)
            : m.settingsDevicesSignInsFailed({ who: computer, provider: name }));
      return {
        ...base("ended", title),
        problem: said,
        buttons: [
          primary(
            "retry",
            expired
              ? m.settingsForgeNewCode()
              : flow?.ended?.stop === "no-login-session"
                ? m.shellGateFreshCheckAction()
                : m.settingsForgeTryAgain(),
            busy,
          ),
          plain("another", m.settingsPhoneConnectAnother()),
          plain("close", m.settingsAddProjectClose()),
        ],
      };
    }
    case "connected":
      return {
        ...base("connected", m.settingsPhoneConnectConnected({ provider: name, computer })),
        lines: [m.settingsPhoneConnectStay({ computer })],
        buttons: [primary("done", m.settingsDevicesDone())],
      };
    case "manage":
    case "rename":
    case "remove":
      return accountStep(state, facts, { base, plain, primary, cancelButton, computer });
    default:
      return base("closed", "");
  }
}

type Parts = {
  base: (id: string, title: string) => PhoneSignInStep;
  plain: (id: string, label: string) => PhoneSignInStep["buttons"][number];
  primary: (id: string, label: string, busy?: boolean) => PhoneSignInStep["buttons"][number];
  cancelButton: PhoneSignInStep["buttons"][number];
  computer: string;
};

function flowStep(
  state: PhoneSignInState,
  facts: PhoneSignInFacts,
  { base, plain, primary, cancelButton, computer, name }: Parts & { name: string },
): PhoneSignInStep {
  const { flow, signInId } = state;
  const step = base("flow", m.accountsConnectProvider({ provider: name }));
  const foot = m.settingsPhoneConnectKeeps({ computer });
  if (!facts.reached)
    return {
      ...step,
      lines: [m.settingsPhoneConnectOutOfReach({ computer: facts.home })],
      buttons: [cancelButton],
      foot,
    };
  const working: PhoneSignInStep = {
    ...step,
    waiting: m.settingsDevicesSignInsSigningIn({ who: computer, provider: name }),
    buttons: [cancelButton],
    foot,
  };
  if (!flow || !signInId) return working;
  const prompt = flow.prompt;
  if (prompt?.kind === "select" && state.chose !== prompt.promptId)
    return {
      ...step,
      id: `${step.id}:${prompt.promptId}`,
      title: hereAs(prompt.message, computer),
      choices: (prompt.options ?? []).map((option) => ({
        id: `option:${option.id}`,
        label: hereAs(option.label, computer),
        ...(option.description ? { note: hereAs(option.description, computer) } : {}),
      })),
      buttons: [cancelButton],
      foot,
    };
  if (prompt && prompt.kind !== "select") {
    const code = prompt.kind === "manual_code";
    const secret = prompt.kind === "secret";
    const loops = code && returnsToLoopback(flow.link);
    const site = catalogEntry(flow.providerId)?.keySignIn?.site;
    const lines = code
      ? [
          loops
            ? m.settingsDevicesSignInsPasteBackAddress()
            : m.settingsPhoneConnectPageCode({ provider: name }),
          ...(flow.providerId === CLAUDE_PROVIDER_ID
            ? [m.accountsConnectClaudeOwnSubscription()]
            : []),
        ]
      : [
          // A field that hides nothing says the prompt as its own label.
          ...(secret ? [hereAs(prompt.message, computer)] : []),
          ...(secret && site ? [m.accountsConnectKeyWhere({ site, provider: name })] : []),
        ];
    return {
      ...step,
      id: `${step.id}:${prompt.promptId}`,
      lines,
      field: {
        label: code
          ? loops
            ? m.settingsDevicesSignInsAddressFor({ who: computer })
            : m.settingsPhoneConnectPasteHere()
          : secret
            ? m.settingsDevicesSignInsKeyFor({ who: computer })
            : hereAs(prompt.message, computer),
        ...(!code && prompt.placeholder ? { placeholder: prompt.placeholder } : {}),
        ...(prompt.kind === "text" && prompt.value ? { value: prompt.value } : {}),
        secret,
        send: m.accountsConnectSubmit(),
        sending: state.sending === prompt.promptId,
        answer: { signInId, promptId: prompt.promptId },
      },
      buttons: [
        ...(code && flow.link ? [primary("open", m.accountsConnectOpenSignIn())] : []),
        cancelButton,
      ],
      foot,
    };
  }
  if (flow.code) {
    const site =
      catalogEntry(flow.providerId)?.codeSignIn?.enterprise && flow.link
        ? (githubEnterpriseHost(flow.link) ?? GITHUB)
        : (hostOf(flow.link) ?? name);
    return {
      ...step,
      id: `${step.id}:${flow.code.userCode}`,
      lines: [
        m.accountsCodeStepEnter({ site }),
        ...(flow.providerId === COPILOT ? [m.settingsPhoneConnectCopilotApprove()] : []),
      ],
      code: flow.code.userCode,
      waiting: m.accountsCodeStepWaiting({ site }),
      buttons: [
        flow.link
          ? primary("copy-open", m.accountsCodeStepCopyAndOpen({ site }))
          : primary("copy", m.accountsCopyCodeButton()),
        cancelButton,
      ],
      foot,
    };
  }
  if (flow.link)
    return {
      ...working,
      buttons: [plain("open", m.accountsConnectOpenSignIn()), cancelButton],
    };
  return working;
}

function accountStep(
  state: PhoneSignInState,
  facts: PhoneSignInFacts,
  { base, plain, primary, cancelButton, computer }: Parts,
): PhoneSignInStep {
  const account = accountOf(state, facts);
  if (!account)
    return {
      ...base("gone", m.settingsPhoneConnectAnother()),
      lines: [m.settingsPhoneConnectGone({ computer })],
      buttons: [
        primary("another", m.settingsPhoneConnectAnother()),
        plain("close", m.settingsAddProjectClose()),
      ],
    };
  const busy = state.pending !== undefined;
  if (state.at === "rename")
    return {
      ...base("rename", m.settingsSubscriptionsMenuRename()),
      field: {
        label: m.settingsSubscriptionsRenamePlaceholder(),
        value: account.label,
        secret: false,
        send: m.settingsSubscriptionsRenameSave(),
        sending: state.working === "rename",
      },
      buttons: [cancelButton],
    };
  if (state.at === "remove")
    return {
      ...base("remove", m.settingsPhoneConnectReasonRemove({ account: account.label, computer })),
      lines: [m.settingsPhoneConnectRemoveAsk({ computer })],
      buttons: [
        {
          id: "remove-yes",
          label: m.settingsSubscriptionsMenuDisconnect(),
          tone: "danger",
          ...(busy || state.working ? { busy: true } : {}),
        },
        cancelButton,
      ],
    };
  const custom = catalogEntry(account.providerId) === undefined;
  const lapsed = !account.connected;
  return {
    ...base("manage", account.label),
    lines: [
      catalogEntry(account.providerId)?.name ?? account.providerId,
      ...(account.detail ? [hereAs(account.detail, computer)] : []),
    ],
    buttons: [
      ...(custom
        ? []
        : [
            lapsed
              ? primary("again", m.settingsForgeSignInAgain(), busy)
              : { ...plain("again", m.settingsForgeSignInAgain()), ...(busy ? { busy } : {}) },
          ]),
      ...(lapsed ? [plain("another", m.settingsPhoneConnectAnother())] : []),
      ...(custom || account.providerId === CLAUDE_PROVIDER_ID
        ? []
        : [plain("rename", m.settingsSubscriptionsMenuRename())]),
      account.enabled
        ? plain("pause", m.settingsAutomationPause())
        : plain("resume", m.settingsAutomationResume()),
      { id: "remove", label: m.settingsSubscriptionsMenuDisconnect(), tone: "danger" },
    ],
    foot: m.settingsPhoneConnectStay({ computer }),
  };
}

function hostOf(url: string | undefined): string | undefined {
  try {
    return url ? new URL(url).host.replace(/^(?:www|auth)\./, "") : undefined;
  } catch {
    return undefined;
  }
}

function problem(text: string | undefined): { problem?: string } {
  return text ? { problem: text } : {};
}

function without<K extends keyof PhoneSignInState>(
  state: PhoneSignInState,
  ...keys: K[]
): Omit<PhoneSignInState, K> & Partial<Pick<PhoneSignInState, K>> & PhoneSignInState {
  const next = { ...state };
  for (const key of keys) delete next[key];
  return next as Omit<PhoneSignInState, K> & Partial<Pick<PhoneSignInState, K>> & PhoneSignInState;
}

/* Home's own screen */

export type PhoneSignInHome = {
  title: string;
  line: string;
  choices: PhoneSignInStep["choices"];
  /** What the message box says in place of taking words. */
  box: string;
  problem?: string;
};

/** Home on a first mate with no usable subscription: the computer's first launch, on the phone. */
export function signInHomePage(input: {
  facts: PhoneSignInFacts;
  more?: boolean;
}): PhoneSignInHome {
  const { facts, more } = input;
  const state: PhoneSignInState = { at: "choose", cancels: [] };
  return {
    title: m.shellGateTitle(),
    line: m.settingsPhoneConnectNeedsOne({ computer: facts.home }),
    choices: canStart(facts) ? choices(offered(state, facts), more) : [],
    box: m.shellMainMessageConnectFirst(),
    ...(canStart(facts)
      ? {}
      : {
          problem: facts.takes
            ? m.settingsPhoneAccountsThere({ home: facts.home })
            : m.settingsPhoneConnectUpdate({ computer: facts.home }),
        }),
  };
}

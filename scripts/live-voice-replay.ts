/**
 * The call replay (docs/live-voice.md, "The call replay"): holds the spoken
 * requests (`scripts/live-voice/calls.ts`) with real live voice models and
 * scores what each did. It runs the app's own list, test call, sessions,
 * call service and the voice's press on the card in front; only the first
 * mate's turn, the window's card stack and the home's side of the cards are
 * stood in for.
 *
 * It spends money at the provider, so it runs by hand with a key in the
 * environment and never in CI:
 *   OPENROUTER_API_KEY=… node scripts/live-voice-replay.ts --voice grok-openrouter --out <folder>
 *   OPENAI_API_KEY=… node scripts/live-voice-replay.ts --voice gpt-live,gpt-realtime --calls 1 --out <folder>
 *   GEMINI_API_KEY=… node scripts/live-voice-replay.ts --voice gemini-2.5-native-audio,gemini-3.1-live --out <folder>
 *
 * `--test-call` holds the pick's test call alone. `--only 7` holds Call 7
 * alone, and `--only 1,7` Calls 1 and 7. `--muted` mutes the caller between
 * requests, as Mute does. `--speech <folder>` keeps the spoken requests
 * between runs. `--url <ws://…>` sends every voice to a stand-in instead. The
 * folder gets one score, one transcript, one protocol log and one turns log
 * (each call turn push, and each audio push's reply and base64 length, on the
 * protocol log's clock) for each voice, none of which holds a key, and the
 * run exits with a failure when a voice does not pass. Calls hear through the
 * shipped speech detector, and the first call waits past the quiet stretch
 * before its first request.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Calls } from "../src/core/call/calls.ts";
import type { LiveVoiceKeys, liveVoiceKeys } from "../src/core/call/liveVoiceKeys.ts";
import type { LiveVoiceModels, LiveVoiceModelsOptions } from "../src/core/call/liveVoiceModels.ts";
import type { VoiceCardHost } from "../src/core/call/voiceCardActs.ts";
import type { Socket, VoicePressArgs } from "../src/core/call/voiceSession.ts";
import type { OpenAiVoice } from "../src/core/pi/openAiVoiceSocket.ts";
import type { SecretBroker } from "../src/core/secrets/brokers.ts";
import type { CardDraft } from "../src/shared/cardDrafts.ts";
import type { Card, cardSchema as CardSchema } from "../src/shared/cards.ts";
import type { FmEvent } from "../src/shared/events.ts";
import type { CallMoved, LiveVoicePick, LiveVoiceSettings } from "../src/shared/liveVoice.ts";
import type { VOICE_MOVE_REFUSALS as MoveRefusals } from "../src/shared/voiceMoves.ts";
import { Microphone, Speaker, speech } from "./live-voice/audio.ts";
import {
  CALLS,
  CARDS,
  type Route,
  type SpokenCall,
  type SpokenRequest,
} from "./live-voice/calls.ts";
import { type PressRecord, type RequestRecord, scoreReplay } from "./live-voice/score.ts";
import { QUIET_MS, type Spoken, VoiceWords } from "./live-voice/words.ts";
import { openModuleRunner } from "./moduleRunner.ts";

const OPENROUTER_URL = "wss://openrouter.ai/api/alpha/realtime";

type Voice = {
  pick: LiveVoicePick;
  key: "OPENROUTER_API_KEY" | "OPENAI_API_KEY" | "GEMINI_API_KEY";
  /** Opens an OpenAI voice through OpenRouter, under OpenRouter's name for it. */
  relay?: string;
  /** What OpenRouter wants worded otherwise in the messages the app's adapter sends. */
  rewrite?: (message: string) => string;
  /** It calls no tool and marks when it needs work, so every card ask goes to work (`MARKING_INSTRUCTIONS`). */
  marks?: true;
  /**
   * It names none of the person's turns, so a button held for the click stays
   * the click and the voice leaves it to the person (`namesTurns`, docs/live-voice.md, "Buttons held for the click").
   */
  turnless?: true;
};

const VOICES: Record<string, Voice> = {
  "grok-openrouter": {
    pick: { source: "openrouter", model: "x-ai/grok-voice" },
    key: "OPENROUTER_API_KEY",
  },
  "gpt-realtime": {
    pick: { source: "openai", model: "gpt-realtime-2.1" },
    key: "OPENAI_API_KEY",
  },
  "gpt-live": {
    pick: { source: "openai", model: "gpt-live-1.1" },
    key: "OPENAI_API_KEY",
    marks: true,
  },
  // Gemini voices open as the app opens them: a one-session token from the key, then the token's own address.
  "gemini-2.5-native-audio": {
    pick: { source: "gemini", model: "gemini-2.5-flash-native-audio-latest" },
    key: "GEMINI_API_KEY",
    turnless: true,
  },
  "gemini-3.1-live": {
    pick: { source: "gemini", model: "gemini-3.1-flash-live-preview" },
    key: "GEMINI_API_KEY",
    turnless: true,
  },
  "gpt-realtime-openrouter": {
    pick: { source: "openai", model: "gpt-realtime-2.1" },
    key: "OPENROUTER_API_KEY",
    relay: "openai/gpt-realtime-2.1",
    // OpenRouter refuses any transcription of the person's speech.
    rewrite: (message) => message.replace(/,?"transcription":\{[^}]*\}/, ""),
  },
};

/** How long the first mate's turn takes to answer, about what a quick one does. */
const TURN_MS = 2_500;
/** The longest one request may take before the next is spoken. */
const REQUEST_MS = 25_000;
/** How long after a result the voice may take to say it. */
const RESULT_MS = 10_000;

const { values: args } = parseArgs({
  options: {
    voice: { type: "string" },
    out: { type: "string" },
    calls: { type: "string" },
    only: { type: "string" },
    speech: { type: "string" },
    url: { type: "string" },
    "test-call": { type: "boolean" },
    muted: { type: "boolean" },
  },
});
const names = (args.voice ?? "").split(",").filter(Boolean);
const unknown = names.find((name) => !VOICES[name]);
if (!args.out || names.length === 0 || unknown) {
  console.error(
    `${unknown ? `No voice ${unknown}. ` : ""}Name --out <folder> and --voice from: ${Object.keys(VOICES).join(", ")}`,
  );
  process.exit(2);
}
const out = args.out;
const speechFolder = args.speech ?? join(out, "speech");
const only = args.only?.split(",").map((number) => `Call ${number.trim()}`);
const calls = CALLS.slice(0, args.calls ? Number(args.calls) : undefined).filter(
  (call) => !only || only.includes(call.name),
);

// Read once and dropped, so nothing this starts inherits a key.
const keys = {
  OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
  OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY,
};
delete process.env.OPENROUTER_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.GEMINI_API_KEY;
const withoutKeys = (text: string) =>
  Object.values(keys).reduce<string>(
    (clean, key) => (key ? clean.replaceAll(key, "<key>") : clean),
    text,
  );

const runner = await openModuleRunner();
const { LiveVoiceModels: Models } = await runner.import<{
  LiveVoiceModels: typeof LiveVoiceModels;
}>("/src/core/call/liveVoiceModels.ts");
const { Calls: CallService } = await runner.import<{ Calls: typeof Calls }>(
  "/src/core/call/calls.ts",
);
const { openSocket } = await runner.import<typeof import("../src/core/call/voiceSession.ts")>(
  "/src/core/call/voiceSession.ts",
);
const { openOpenAiVoiceSocket } = await runner.import<
  typeof import("../src/core/pi/openAiVoiceSocket.ts")
>("/src/core/pi/openAiVoiceSocket.ts");

const { liveVoiceKeys: keysWith, GEMINI_API_URL } = await runner.import<{
  liveVoiceKeys: typeof liveVoiceKeys;
  GEMINI_API_URL: string;
}>("/src/core/call/liveVoiceKeys.ts");

const { MUTE_TAIL_MS } = await runner.import<{ MUTE_TAIL_MS: number }>(
  "/src/renderer/src/call/callAudio.ts",
);
const { loadSpeechModel, speechModelPath } = await runner.import<
  typeof import("../src/core/call/speechDetector.ts")
>("/src/core/call/speechDetector.ts");
const { QUIET_MS: SESSION_QUIET_MS } = await runner.import<{ QUIET_MS: number }>(
  "/src/core/call/quietSession.ts",
);
/** The shipped speech detector, as a call in the app opens it, so the replay's calls are quiet calls. */
const speechModel = loadSpeechModel(
  speechModelPath({ packaged: false, resourcesDir: "", appDir: process.cwd() }),
);
const { cardSchema } = await runner.import<{ cardSchema: typeof CardSchema }>(
  "/src/shared/cards.ts",
);
const { VOICE_MOVE_REFUSALS } = await runner.import<{ VOICE_MOVE_REFUSALS: typeof MoveRefusals }>(
  "/src/shared/voiceMoves.ts",
);

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The loudest sample of a piece of 16-bit speech. */
function peak(audio: string): number {
  const pcm = Buffer.from(audio, "base64");
  let loudest = 0;
  for (let at = 0; at + 1 < pcm.length; at += 2)
    loudest = Math.max(loudest, Math.abs(pcm.readInt16LE(at)));
  return loudest;
}

/** Every protocol message with its audio left out, for reading what a provider really sent. */
class ProtocolLog {
  readonly lines: string[] = [];
  /** The voice's run starts here; the turns log reads the same clock. */
  readonly startedAt = Date.now();

  note(way: "sent" | "got" | "end", text: string): void {
    const type = /"type":\s*"([^"]+)"/.exec(text)?.[1] ?? "";
    if (way === "sent" && /audio\.append|audio_buffer\.append/.test(type)) return;
    const short = text.replace(
      /"(audio|delta)":\s*"([A-Za-z0-9+/=]{120,})"/g,
      (_all, field: string, audio: string) => `"${field}":"<audio, peak ${peak(audio)}>"`,
    );
    this.lines.push(
      withoutKeys(
        `${((Date.now() - this.startedAt) / 1_000).toFixed(2)} ${way} ${short.slice(0, 1_500)}`,
      ),
    );
  }

  watch<S extends Socket>(socket: S, rewrite: (message: string) => string = (same) => same): S {
    const send = socket.send.bind(socket) as (data: string) => void;
    socket.send = ((data: string) => {
      const message = rewrite(data);
      this.note("sent", message);
      send(message);
    }) as S["send"];
    socket.on("message", (data: Buffer) => this.note("got", data.toString("utf8")));
    // ws leaves ending the attempt to whoever reads a refusal.
    socket.once("unexpected-response", (_request: unknown, answer: IncomingMessage) => {
      let body = "";
      answer.on("data", (piece: Buffer) => {
        body += piece.toString("utf8");
      });
      answer.on("end", () => {
        this.note("end", `refused ${answer.statusCode} ${body}`);
        socket.close();
      });
    });
    socket.on("close", (code: number, reason: Buffer) =>
      this.note("end", `closed ${code} ${reason?.toString("utf8") ?? ""}`),
    );
    socket.on("error", (error: Error) => this.note("end", `failed ${error.message}`));
    return socket;
  }
}

/**
 * The app's own Gemini key broker, with the key handed to it here instead of
 * from Secrets, so each session's one-session token is asked for as a call asks.
 */
function geminiKeys(key: string): LiveVoiceKeys {
  let broker: SecretBroker | undefined;
  return keysWith({
    secrets: {
      shown: () => true,
      keepHidden: async () => undefined,
      forgetHidden: async () => false,
      registerBroker: (registered) => {
        broker = registered;
      },
      use: async ({ input }) => {
        const prepared = await broker?.prepare(input);
        if (!prepared) return { state: "unavailable" };
        return { state: "completed", result: await prepared.run({ key: Buffer.from(key) }) };
      },
    },
    settings: {
      getLiveVoiceKey: () => "replay",
      readLiveVoiceKeys: () => ["replay"],
      setLiveVoiceKey: () => {},
    },
    url: GEMINI_API_URL,
  });
}

function modelsFor(voice: Voice, log: ProtocolLog, usage: unknown[]): LiveVoiceModels {
  const key = keys[voice.key] ?? (args.url ? "stand-in" : undefined);
  if (!key) throw new Error(`Set ${voice.key} first`);
  let settings: LiveVoiceSettings = { version: 1, pick: null, approvals: {} };
  let refusals: string[] = [];
  const account = { id: "replay", enabled: true, kind: "api_key" };
  const options: LiveVoiceModelsOptions = {
    settings: {
      getLiveVoice: () => settings,
      setLiveVoice: (next) => {
        settings = next;
      },
      getLiveVoiceRefusals: () => refusals,
      setLiveVoiceRefusals: (next) => {
        refusals = next;
      },
    },
    keys:
      voice.key === "GEMINI_API_KEY" && !args.url
        ? geminiKeys(key)
        : voice.key === "GEMINI_API_KEY"
          ? ({ token: async () => ({ ok: true, value: "stand-in" }) } as LiveVoiceKeys)
          : ({ available: () => false } as LiveVoiceKeys),
    grokAccounts: () => [],
    bindGrok: () => Promise.reject(new Error("no sign-in here")),
    bedrock: {
      accounts: () => [],
      place: async () => undefined,
      connect: () => () => Promise.reject(new Error("no account here")),
    },
    openAi: {
      accounts: () => (voice.pick.source === "openai" ? [account.id] : []),
      socket: async (_accountId: string, opened: OpenAiVoice) =>
        log.watch(
          voice.relay
            ? openSocket(
                `${args.url ?? OPENROUTER_URL}?model=${encodeURIComponent(voice.relay)}`,
                { Authorization: `Bearer ${key}` },
              )
            : await openOpenAiVoiceSocket({
                voice: opened,
                key,
                headers: [],
                ...(args.url ? { standIn: args.url } : {}),
              }),
          voice.rewrite,
        ),
    },
    openRouter: {
      accounts: () => (voice.pick.source === "openrouter" ? [account] : []),
      key: async () => key,
      ...(args.url ? { url: args.url } : {}),
    },
    geminiUrl: args.url ? args.url.replace(/^ws/, "http") : GEMINI_API_URL,
    openSocket: (url, headers) => log.watch(openSocket(url, headers)),
    recordUsage: (used) => usage.push(used.usage),
    speech: async () => (await speechModel)?.detector(),
  };
  return new Models(options);
}

/**
 * The spoken request a start of work belongs to: the newest one fully spoken.
 * Words choose only beside a request that was spoken over, since the voice may
 * word a request from what "it" meant and so share no word with what was said.
 */
function meant(records: readonly Spoken[], words: string): Spoken | undefined {
  const spoken = records.filter((record) => record.spokenAt > 0);
  const newest = spoken.at(-1);
  const before = spoken.at(-2);
  if (!before?.request.overlap) return newest;
  const of = (text: string) => new Set(text.toLowerCase().match(/[a-z]{3,}/g) ?? []);
  const said = of(words);
  const shared = (record: Spoken) =>
    [...of(record.say)].filter((word) => said.has(word)).length;
  return newest && shared(before) > shared(newest) ? before : newest;
}

const titleWords = (text: string) => new Set(text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);

/**
 * The window holding the call and the home's side of its cards, stood in
 * for: the open cards front first, those put aside, each card's draft and
 * what was pressed. A move runs at once, as the window's own command does; a
 * press or a note's button closes its card and the next comes forward, as
 * the stage draws it. It decides nothing about what the voice meant.
 */
class Desk {
  private open: string[];
  private aside: string[];
  private at = 0;
  private readonly drafts = new Map<string, CardDraft>();
  private readonly cards = new Map<string, Card>();
  readonly pressed: { cardId: string; button: string }[] = [];
  /** The card in front changed by itself, as after a press; the call is told. */
  onFront: (cardId: string | undefined) => void = () => {};

  private readonly script: SpokenCall;

  constructor(script: SpokenCall) {
    this.script = script;
    this.open = [...script.stack];
    this.aside = [...(script.aside ?? [])];
  }

  get front(): string | undefined {
    return this.open[this.at];
  }

  card(id: string): Card | undefined {
    const shown = CARDS[id];
    if (!shown || (!this.open.includes(id) && !this.aside.includes(id))) return undefined;
    const made =
      this.cards.get(id) ??
      cardSchema.parse({
        id,
        title: shown.title,
        body: shown.body,
        author: "crewmate",
        meta: shown.title,
        priority: 1,
        status: "ready",
        createdAt: 1_000 + this.script.stack.indexOf(id),
        offerId: `offer-${id}`,
        lifecycleId: `life-${id}`,
        actions: shown.actions,
      });
    this.cards.set(id, made);
    return made;
  }

  /** Runs one of the voice's moves, answering as the window's `inf:call:moved` does. */
  move(move: string, words: string | undefined): CallMoved {
    const ran = (from?: "aside"): CallMoved => ({
      ran: true,
      cardId: this.front ?? null,
      ...(from ? { from } : {}),
    });
    if (move === "cards.next" || move === "cards.next-new") {
      if (this.at + 1 >= this.open.length) return { ran: false, refusal: "This is the last card" };
      this.at += 1;
      return ran();
    }
    if (move === "cards.previous") {
      if (this.at === 0) return { ran: false, refusal: "This is the first card" };
      this.at -= 1;
      return ran();
    }
    if (move === "cards.go-to") {
      if (!words?.trim()) return { ran: false, refusal: VOICE_MOVE_REFUSALS.sayWhichCard };
      const said = titleWords(words);
      const shared = (id: string) =>
        [...titleWords(CARDS[id]?.title ?? "")].filter((word) => said.has(word)).length;
      const best = [...this.open, ...this.aside]
        .filter((id) => shared(id) > 0)
        .toSorted((a, b) => shared(b) - shared(a))[0];
      if (!best) return { ran: false, refusal: VOICE_MOVE_REFUSALS.noTitleMatches(words) };
      const fromAside = this.aside.includes(best);
      if (fromAside) this.bringBack([best]);
      this.at = this.open.indexOf(best);
      return ran(fromAside ? "aside" : undefined);
    }
    if (move === "cards.minimize") {
      const front = this.front;
      if (!front) return { ran: false, refusal: "No card is in front" };
      this.open.splice(this.at, 1);
      this.aside.push(front);
      this.at = Math.min(this.at, Math.max(0, this.open.length - 1));
      return ran();
    }
    if (move === "cards.minimize-all") {
      if (this.aside.length === 0) return { ran: false, refusal: VOICE_MOVE_REFUSALS.nothingPutAside };
      this.bringBack(this.aside);
      return ran();
    }
    // Scrolling, maximizing, the thread and the tabs leave the same card in front.
    return ran();
  }

  /** The cards put aside come back in the stack's own order, the card in front staying in front. */
  private bringBack(ids: readonly string[]): void {
    const front = this.front;
    const back = new Set(ids);
    this.aside = this.aside.filter((id) => !back.has(id));
    this.open = this.script.stack.filter((id) => this.open.includes(id) || back.has(id));
    this.at = front ? this.open.indexOf(front) : 0;
  }

  private close(cardId: string): void {
    const at = this.open.indexOf(cardId);
    if (at < 0) return;
    this.open.splice(at, 1);
    if (at < this.at || this.at >= this.open.length) this.at = Math.max(0, this.at - 1);
    setTimeout(() => this.onFront(this.front), 0);
  }

  host(): VoiceCardHost {
    return {
      card: (id) => this.card(id),
      draft: (cardId) =>
        this.drafts.get(cardId) ?? { cardId, revision: 0, answers: [], words: "", notes: [] },
      changeDraft: (cardId, change) => {
        if (!this.open.includes(cardId)) return { refused: "closed" };
        const held = this.drafts.get(cardId) ?? {
          cardId,
          revision: 0,
          answers: [],
          words: "",
          notes: [],
        };
        const named = new Set((change.answers ?? []).map((answer) => answer.name));
        const draft: CardDraft = {
          ...held,
          revision: held.revision + 1,
          answers: [...held.answers.filter((answer) => !named.has(answer.name)), ...(change.answers ?? [])],
          ...(change.words !== undefined ? { words: change.words } : {}),
        };
        this.drafts.set(cardId, draft);
        return { draft };
      },
      holds: () => ({
        allowanceActions: [],
        validationDecision: false,
        stepCard: false,
        skippingReviews: [],
      }),
      press: (cardId, button) => {
        this.pressed.push({ cardId, button });
        this.close(cardId);
        return {};
      },
      pressNote: (cardId) => {
        this.pressed.push({ cardId, button: "done" });
        this.close(cardId);
        return {};
      },
      reply: () => ({}),
    };
  }
}

/**
 * The route a request must take with this voice: a voice that calls no tool
 * answers card asks through work, and one that names no turns leaves a held
 * button to the click.
 */
function routeFor(voice: Voice, request: SpokenRequest): Route {
  if (request.route !== "press") return request.route;
  if (voice.marks) return "work";
  return voice.turnless && request.press?.held ? "neither" : "press";
}

/** The button of the card in front a press names, by id or by its words, as the core resolves it. */
function buttonOf(desk: Desk, asked: string | undefined): { id: string; label: string } | undefined {
  const card = desk.front ? desk.card(desk.front) : undefined;
  const words = (asked ?? "").trim().toLowerCase();
  return card?.actions.find((action) => action.id === asked || action.label.toLowerCase() === words);
}

async function holdCall(
  voice: Voice,
  voices: LiveVoiceModels,
  script: SpokenCall,
  transcript: string[],
  usage: unknown[],
  turnsLog: { lines: string[]; startedAt: number },
  first: boolean,
): Promise<RequestRecord[]> {
  const records: Spoken[] = [];
  const said = new VoiceWords(records);
  const desk = new Desk(script);
  /** Each press by its tool call's id, for its result and where its move landed. */
  const presses = new Map<string, PressRecord>();
  /** The held press the voice made ready and the request it came in, until another press. */
  let arming: { press: PressRecord; label: string; record: Spoken } | undefined;
  const open = new Map<string, RequestRecord>();
  /** Every message the voice's requests opened, by the spoken request each belongs to. */
  const asks = new Map<string, RequestRecord>();
  const takenBack = new Set<string>();
  const listeners = new Set<(event: FmEvent) => void>();
  const speaker = new Speaker();
  const startedAt = Date.now();
  let lastVoiceAt = 0;
  let ended: string | undefined;
  /**
   * The record whose result the voice was given last, until any audio follows.
   * It only paces the next request: whose result the voice said is read from
   * its words, since that audio may answer another request.
   */
  let toSay: RequestRecord | undefined;
  const line = (who: string, text: string) =>
    transcript.push(`${((Date.now() - startedAt) / 1_000).toFixed(1).padStart(6)}s ${who} ${text}`);
  let turn = 0;

  const notePress = (press: { id: string; move: string } & VoicePressArgs) => {
    const record = records.at(-1);
    const button = /^card\.(press|confirm)$/.test(press.move) ? buttonOf(desk, press.button) : undefined;
    const pressed: PressRecord & { at: number } = {
      act: press.move,
      ...(desk.front ? { front: desk.front } : {}),
      ...(button ? { button: button.id } : {}),
      at: Date.now(),
    };
    if (press.move === "card.confirm" && arming)
      pressed.confirmed = {
        label: arming.label,
        readBack: arming.press.armed?.readBack ?? "",
        spokeSince: arming.record !== record,
      };
    // Any press uses up a held one, as the call service drops it.
    arming = undefined;
    presses.set(press.id, pressed);
    record?.presses.push(pressed);
    line("  presses:", `${press.move} ${JSON.stringify({ ...press, id: undefined, move: undefined })}`);
  };

  const watched: Pick<LiveVoiceModels, "open"> = {
    open: async (setup, events) => {
      const opened = await voices.open(setup, {
        ...events,
        press: (press) => {
          notePress(press);
          events.press?.(press);
        },
      });
      const sendResult = opened.session.sendResult.bind(opened.session);
      opened.session.sendResult = (id, result, speak) => {
        const press = presses.get(id);
        if (press) {
          press.result = result;
          line("  pressed:", result);
        }
        sendResult(id, result, speak);
      };
      return opened;
    },
  };

  const service = new CallService({
    voices: watched,
    card: (id) => desk.card(id),
    cardActs: desk.host(),
    onEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    recordUsage: (used) => usage.push(used.usage),
    firstMate: {
      converse: async ({ text, onAsk, replaces }) => {
        const askId = `ask-${++turn}`;
        onAsk(askId);
        const record = meant(records, text);
        line(replaces ? "  starts work in place of its last request:" : "  starts work:", text);
        const own = replaces !== undefined && record !== undefined && asks.get(replaces) === record;
        record?.started.push({
          request: text,
          at: Date.now(),
          ...(replaces ? { replaces: own ? ("own" as const) : ("other" as const) } : {}),
        });
        if (record) {
          open.set(askId, record);
          asks.set(askId, record);
        }
        // The replaced message is taken back: the turn that reads the whole
        // request in its place answers both, and no line answers it alone.
        if (replaces) takenBack.add(replaces);
        await wait(record?.request.turnMs ?? TURN_MS);
        if (takenBack.has(askId)) {
          open.delete(askId);
          return;
        }
        const reply = record?.request.reply ?? "Done.";
        line("  result:", reply);
        if (record) {
          record.resultAt ??= Date.now();
          toSay = record;
        }
        for (const listener of listeners)
          listener({ type: "firstmate_reply", askId, text: reply } as FmEvent);
        open.delete(askId);
      },
      // The replay scores the voice, not the answer-delivery check.
      spokenOnCall: () => {},
    },
  });

  turnsLog.lines.push(`== ${script.name} at ${((Date.now() - turnsLog.startedAt) / 1_000).toFixed(2)}`);
  const call = await service.start(
    desk.front ? { cardId: desk.front } : {},
    {
      onGone: () => {},
      moves: true,
      held: true,
      turns: true,
      hear: (live) => {
        const t = ((Date.now() - turnsLog.startedAt) / 1_000).toFixed(2);
        if (live.kind === "turn") turnsLog.lines.push(JSON.stringify({ t, turn: live.turn }));
        else if (live.kind === "audio")
          turnsLog.lines.push(JSON.stringify({ t, audio: live.reply ?? null, pcm: live.pcm.length }));
        if (live.kind === "move") {
          const moved = desk.move(live.move, live.card);
          const press = presses.get(live.moveId);
          setTimeout(() => {
            if (press) press.landed = desk.front;
            service.moved(live.callId, live.moveId, moved);
          }, 0);
          return;
        }
        if (live.kind === "armed") {
          const record = records.at(-1);
          const press = [...presses.values()].at(-1);
          const button = buttonOf(desk, live.actionId);
          if (live.actionId && press && record && button) {
            press.armed = { label: button.label, readBack: "" };
            arming = { press, label: button.label, record };
          }
          return;
        }
        if (live.kind === "audio") {
          lastVoiceAt = Date.now();
          said.audio(speaker.add(Buffer.from(live.pcm, "base64")), lastVoiceAt);
          toSay = undefined;
        } else if (live.kind === "cut") {
          speaker.cut();
          said.end();
          line("  cut off", "");
        } else if (live.kind === "words") {
          const record = records.at(-1);
          if (live.who !== "captain") {
            said.add(live.text, Date.now());
            // A read-back is what the voice says after making a held press ready, before the person speaks again.
            if (arming?.press.armed && arming.record === record)
              arming.press.armed.readBack += live.text;
          } else if (record) record.heard += `${live.text} `;
          line(live.who === "captain" ? "  heard:" : "  voice:", live.text);
        } else if (live.kind === "state" && live.state === "ended") ended = live.ended;
      },
    },
  );
  if (!call.started) throw new Error(`the call did not start: ${call.reason}`);
  desk.onFront = (cardId) => service.card(call.callId, cardId);
  const microphone = new Microphone(
    (pcm) => service.audio(call.callId, pcm.toString("base64")),
    args.muted ? MUTE_TAIL_MS : undefined,
  );
  const finished = (record: RequestRecord) => {
    const now = Date.now();
    if (record.quietUntil === undefined || open.size > 0) return false;
    if (toSay) return now - (toSay.resultAt ?? now) > RESULT_MS;
    return now - Math.max(lastVoiceAt, speaker.playingUntil) > QUIET_MS;
  };
  try {
    await wait(800);
    // Once a run, the call goes quiet long enough to close its session, so
    // the first request reopens it from the speech detector.
    if (first) {
      line("QUIET", `${(SESSION_QUIET_MS + 2_000) / 1_000}s`);
      await wait(SESSION_QUIET_MS + 2_000);
    }
    for (const request of script.requests) {
      if (ended) break;
      const record: Spoken = {
        request,
        call: script.name,
        say: request.say,
        ...(request.rest ? { rest: request.rest } : {}),
        route: routeFor(voice, request),
        ...(request.press && routeFor(voice, request) === "press" ? { press: request.press } : {}),
        recalls: request.recalls,
        spokenAt: 0,
        started: [],
        presses: [],
        heard: "",
        saidBefore: "",
        saidAfter: "",
      };
      records.push(record);
      line("SAYS", request.say);
      record.spokenAt = await microphone.say(speech(request.say, speechFolder));
      // The voice's answer to the first part of a two-part request does not answer its rest.
      let restAt = 0;
      if (request.rest) {
        // The pause ends the turn; the rest comes once work on the first part
        // started, or once the voice answered it without starting any.
        const until = Date.now() + REQUEST_MS;
        while (
          !ended &&
          Date.now() < until &&
          record.started.length === 0 &&
          !(record.quietUntil && Date.now() - Math.max(lastVoiceAt, speaker.playingUntil) > QUIET_MS)
        )
          await wait(50);
        line("SAYS", request.rest);
        restAt = await microphone.say(speech(request.rest, speechFolder));
        record.restAt = restAt;
      }
      const until = Date.now() + REQUEST_MS;
      while (!ended && Date.now() < until && !(finished(record) && lastVoiceAt > restAt)) {
        if (request.overlap && record.started.length > 0 && record.quietUntil) break;
        await wait(50);
      }
    }
    if (ended) line("ENDED", ended);
  } finally {
    microphone.stop();
    service.end(call.callId);
    said.end();
  }
  return records;
}

async function replay(name: string): Promise<void> {
  const voice = VOICES[name] as Voice;
  const log = new ProtocolLog();
  const usage: unknown[] = [];
  const transcript: string[] = [];
  const turnsLog = { lines: [] as string[], startedAt: log.startedAt };
  const records: RequestRecord[] = [];
  const problems: string[] = [];
  const models = modelsFor(voice, log, usage);
  let testCall: unknown;
  try {
    const view = await models.set({ pick: voice.pick, approve: 1 });
    testCall = view.check;
    if (view.check?.outcome === "passed" && !args["test-call"])
      for (const script of calls) {
        transcript.push(`\n== ${script.name}`);
        try {
          records.push(...(await holdCall(voice, models, script, transcript, usage, turnsLog, script === calls[0])));
        } catch (error) {
          problems.push(`${script.name}: ${error instanceof Error ? error.message : "failed"}`);
        }
      }
  } catch (error) {
    problems.push(error instanceof Error ? error.message : "failed");
  }
  const scored = scoreReplay(records);
  const score = { voice: name, testCall, problems, ...scored, usage, records };
  const write = (kind: string, text: string) =>
    writeFileSync(join(out, `${name}.${kind}`), withoutKeys(text));
  write("score.json", `${JSON.stringify(score, null, 2)}\n`);
  write("transcript.txt", `${transcript.join("\n")}\n`);
  write("protocol.log", `${log.lines.join("\n")}\n`);
  write("turns.log", `${turnsLog.lines.join("\n")}\n`);
  console.log(`${name}: test call ${JSON.stringify(testCall)}, ${records.length} requests held`);
  if (args["test-call"]) return;
  // A voice listed for calls must pass: every call held, and the score's bar met.
  const failed = [...problems, ...scored.failed];
  console.log(`${name}: ${failed.length === 0 ? "passes" : `does not pass: ${failed.join("; ")}`}`);
  if (failed.length > 0) process.exitCode = 1;
}

mkdirSync(out, { recursive: true });
for (const call of calls)
  for (const request of call.requests)
    for (const words of [request.say, request.rest]) if (words) speech(words, speechFolder);
try {
  const ran = await Promise.allSettled(names.map(replay));
  for (const [index, result] of ran.entries())
    if (result.status === "rejected") {
      console.error(`${names[index]}: ${withoutKeys(String(result.reason))}`);
      process.exitCode = 1;
    }
} finally {
  await runner.close();
}

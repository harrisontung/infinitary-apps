import type { CallTurn, CallTurnWord } from "@shared/liveVoice";
import { SAME_TURN_MS } from "./heardTurns";

/**
 * A call's words as open turns (docs/live-voice.md, "Turns"): one turn per
 * exchange, holding the captain's words in order, the requests that took
 * them, the voice's words and one answer, under one key for its whole life.
 * The rule reads typed call events, each timed on the call's own clock, and
 * never the words' meaning: where a turn ends comes from the speech
 * detector, the provider's item ids, the requests and answers, the voice's
 * replies, a typed message, the call's end and the time between them.
 * It draws nothing; every window and phone draws the snapshots it gives.
 */

/**
 * How long the captain stays quiet before their turn takes no more words:
 * long enough for a pause mid-request, short enough that the next request
 * after an answer opens a new bubble.
 */
export const QUIET_TURN_MS = 5_000;

/**
 * How long after the voice's audio ran out of playback a reply counts as
 * over. Providers send speech faster than it plays but not always evenly; a
 * gap shorter than this between two pieces is one reply.
 */
export const REPLY_GAP_MS = 500;

/** The voice's speech is 24 kHz 16-bit mono: bytes a millisecond of playback. */
export const VOICE_BYTES_MS = 48;

/** `speech`: the app's own speech detector heard the captain start (`on`) or stop. */
export type CallTurnEvent = {
  at: number;
} & (
  | { kind: "speech"; on: boolean }
  /**
   * Words the provider heard. With `item`, `text` is the whole of that item
   * so far and replaces what it held; without, it is a piece that follows
   * the last one. `interim` words may still change.
   */
  | { kind: "heard"; text: string; item?: string; interim?: true }
  /** The provider took the captain's turn as `item`, whose words may come later. */
  | { kind: "taken"; item: string }
  /** The voice began a reply, with its first audio or words. */
  | { kind: "reply-start"; reply: string }
  /** Words of the voice's current reply. */
  | { kind: "said"; text: string }
  /** The captain talked over the voice: the reply stops where it was. */
  | { kind: "reply-cut"; reply: string }
  /** The reply's audio finished playing. */
  | { kind: "reply-end"; reply: string }
  /**
   * The voice sent a request (`id`, its work call's) in these words;
   * `replaces` names the message of the request it takes the place of.
   */
  | { kind: "request"; id: string; text: string; replaces?: string }
  /** The request opened message `ask`. */
  | { kind: "asked"; id: string; ask: string }
  /** The request reached no first mate, so nothing took its words. */
  | { kind: "unsent"; id: string }
  /**
   * The first mate answered message `ask` and, with it, every message in
   * `also`; `text` absent when its turn failed. `spoken` says the voice was
   * handed it to say, so its next reply says it.
   */
  | { kind: "answer"; ask: string; text?: string; also: readonly string[]; spoken: boolean }
  /** The voice pressed a move or an answer on the cards. */
  | { kind: "press"; id: string; move: string }
  /** The captain sent a typed message. */
  | { kind: "typed" }
  /** The call ended. */
  | { kind: "end" }
  /** Only time passed. */
  | { kind: "tick" }
);

type Request = CallTurn["requests"][number] & { took: string[] };

type Turn = Omit<CallTurn, "requests"> & {
  requests: Request[];
  /** When the captain last spoke or was heard in it. */
  lastCaptainAt: number;
  /** Closed by the voice's own answer rather than the first mate's. */
  byVoice?: true;
};

type Reply = { id: string; turn: string; at: number; speaksAnswer: boolean };

const PIECE = "piece-";

/** Joins a piece of words to the last, as the provider spaced them; whole pieces get one space. */
function join(before: string, piece: string): string {
  if (!before) return piece.trimStart();
  return /\s$/.test(before) || /^\s/.test(piece) ? before + piece : `${before} ${piece}`;
}

export class CallTurns {
  private readonly turns: Turn[] = [];
  /** Which turn holds each provider item, for words written out after their turn moved on. */
  private readonly items = new Map<string, string>();
  private count = 0;
  private pieces = 0;
  private reply: Reply | undefined;
  /** The turn whose answer the voice was handed to say, until its next reply starts. */
  private speaker: string | undefined;
  private hearing = false;

  /** `prefix` makes every key unique past the call, as the record keeps them. */
  constructor(private readonly prefix: string) {}

  /** Every turn as it stands, oldest first. */
  get all(): CallTurn[] {
    return this.turns.map(snapshot);
  }

  /** The key of the turn holding request `id`. */
  turnOf(id: string): string | undefined {
    return this.turns.find((turn) => turn.requests.some((request) => request.id === id))?.key;
  }

  /** The next moment time alone changes a turn, on the call's clock. */
  get deadline(): number | undefined {
    const times: number[] = [];
    const open = this.open();
    if (open && !open.hearing) times.push(open.lastCaptainAt + QUIET_TURN_MS);
    if (this.voiceMayAnswer() && this.reply) times.push(this.reply.at + SAME_TURN_MS);
    return times.length > 0 ? Math.min(...times) : undefined;
  }

  /** Takes one event and returns each turn it changed, as it now stands. */
  step(event: CallTurnEvent): CallTurn[] {
    const before = new Map(this.turns.map((turn) => [turn.key, JSON.stringify(snapshot(turn))]));
    this.pass(event.at);
    this.take(event);
    return this.turns.map(snapshot).filter((turn) => before.get(turn.key) !== JSON.stringify(turn));
  }

  private take(event: CallTurnEvent): void {
    const at = event.at;
    switch (event.kind) {
      case "speech": {
        this.hearing = event.on;
        if (event.on) {
          const turn = this.openOrNew(at);
          turn.hearing = true;
          turn.lastCaptainAt = at;
        } else {
          const turn = this.open();
          if (turn) {
            turn.hearing = false;
            turn.lastCaptainAt = at;
          }
        }
        return;
      }
      case "heard":
        this.heard(event.text, at, event.item, event.interim);
        return;
      case "taken": {
        if (this.items.has(event.item)) return;
        const turn = this.openOrNew(at);
        turn.words.push({ id: event.item, text: "", settled: false, sent: false });
        this.items.set(event.item, turn.key);
        return;
      }
      case "reply-start": {
        const answering = this.speaker ? this.byKey(this.speaker) : undefined;
        delete this.speaker;
        const turn = answering ?? this.openOrNew(at, false);
        turn.voice = { reply: event.reply, text: "" };
        this.reply = { id: event.reply, turn: turn.key, at, speaksAnswer: Boolean(answering) };
        return;
      }
      case "said": {
        const turn = this.reply && this.byKey(this.reply.turn);
        if (turn?.voice?.reply === this.reply?.id && turn?.voice)
          turn.voice.text = join(turn.voice.text, event.text);
        return;
      }
      case "reply-cut":
      case "reply-end": {
        const reply = this.reply;
        if (!reply || reply.id !== event.reply) return;
        delete this.reply;
        const turn = this.byKey(reply.turn);
        if (!turn?.voice || turn.voice.reply !== reply.id) return;
        if (event.kind === "reply-end") {
          turn.voice.ended = "done";
          if (!reply.speaksAnswer && !turn.closed && !working(turn))
            this.close(turn, "answered", true);
        } else if (!reply.speaksAnswer && at - reply.at < SAME_TURN_MS && !turn.closed)
          // An answer cut inside its first second answered nothing: the
          // captain was still talking, and the turn goes on taking words.
          delete turn.voice;
        else turn.voice.ended = "cut";
        return;
      }
      case "request":
        this.request(event.id, event.text, at, event.replaces);
        return;
      case "asked": {
        const request = this.requestById(event.id);
        if (request) request.ask = event.ask;
        return;
      }
      case "unsent": {
        const turn = this.turns.find((one) => one.requests.some((r) => r.id === event.id));
        if (!turn) return;
        const request = turn.requests.find((r) => r.id === event.id);
        turn.requests = turn.requests.filter((r) => r.id !== event.id);
        for (const word of turn.words) if (request?.took.includes(word.id)) word.sent = false;
        turn.working = working(turn);
        return;
      }
      case "answer":
        this.answer(event.ask, event.also, event.text, event.spoken);
        return;
      case "press": {
        const turn = this.target(at);
        this.send(turn);
        turn.presses.push({ id: event.id, move: event.move });
        return;
      }
      case "typed": {
        const turn = this.open();
        if (turn) this.close(turn, "typed");
        return;
      }
      case "end":
        for (const turn of this.turns) if (!turn.closed) this.close(turn, "ended");
        delete this.reply;
        delete this.speaker;
        return;
      case "tick":
        return;
    }
  }

  /** What time alone did up to `at`: the voice's answer of a second uncut, and the captain's quiet. */
  private pass(at: number): void {
    const reply = this.reply;
    if (reply && this.voiceMayAnswer() && at - reply.at >= SAME_TURN_MS) {
      const turn = this.byKey(reply.turn);
      if (turn) this.close(turn, "answered", true);
    }
    const open = this.open();
    if (open && !open.hearing && at - open.lastCaptainAt >= QUIET_TURN_MS)
      this.close(open, "quiet");
  }

  /** Whether the current reply, by running a second uncut, answers its turn. */
  private voiceMayAnswer(): boolean {
    const reply = this.reply;
    if (!reply || reply.speaksAnswer) return false;
    const turn = this.byKey(reply.turn);
    return Boolean(turn && !turn.closed && !working(turn));
  }

  private heard(text: string, at: number, item?: string, interim?: true): void {
    if (item !== undefined) {
      const holder = this.items.get(item);
      const turn = holder ? this.byKey(holder) : undefined;
      const word = turn?.words.find((one) => one.id === item);
      if (turn && word) {
        // Its own words written out or corrected, in the turn that holds the
        // item, even after that turn moved on: never a second copy.
        word.text = text.trim();
        word.settled = !interim;
        if (!turn.closed) turn.lastCaptainAt = at;
        return;
      }
      const open = this.openOrNew(at);
      open.words.push({ id: item, text: text.trim(), settled: !interim, sent: false });
      this.items.set(item, open.key);
      open.lastCaptainAt = at;
      return;
    }
    if (!text.trim()) return;
    const open = this.openOrNew(at);
    const last = open.words.at(-1);
    if (last?.id.startsWith(PIECE) && !last.sent) last.text = join(last.text, text);
    else
      open.words.push({
        id: `${PIECE}${++this.pieces}`,
        text: text.trimStart(),
        settled: true,
        sent: false,
      });
    open.lastCaptainAt = at;
  }

  /**
   * A request takes every word not yet sent in its turn; one replacing an
   * earlier request takes that one's words too, so the whole stands alone
   * in the turn holding the newest words.
   */
  private request(id: string, text: string, at: number, replaces?: string): void {
    if (this.requestById(id)) return;
    const replaced = replaces
      ? this.turns.find((turn) => turn.requests.some((request) => request.ask === replaces))
      : undefined;
    const turn = replaced && !this.waiting() ? replaced : this.target(at);
    const took = this.send(turn);
    if (replaced && replaces) {
      const old = replaced.requests.find((request) => request.ask === replaces);
      replaced.requests = replaced.requests.filter((request) => request !== old);
      const moving = replaced.words.filter((word) => old?.took.includes(word.id));
      if (replaced !== turn) {
        replaced.words = replaced.words.filter((word) => !moving.includes(word));
        turn.words.unshift(...moving);
        for (const word of moving) this.items.set(word.id, turn.key);
        replaced.working = working(replaced);
      }
      took.unshift(...moving.map((word) => word.id));
    }
    turn.requests.push({ id, text, open: true, took });
    turn.working = true;
  }

  private answer(
    ask: string,
    also: readonly string[],
    text: string | undefined,
    spoken: boolean,
  ): void {
    const asks = new Set([ask, ...also]);
    let saying: Turn | undefined;
    for (const turn of this.turns) {
      const answered = turn.requests.filter(
        (request) => request.open && request.ask && asks.has(request.ask),
      );
      const own = turn.requests.some((request) => request.ask === ask);
      if (answered.length === 0 && !own) continue;
      for (const request of answered) request.open = false;
      if (own) {
        if (text !== undefined) turn.answer = text;
        saying = turn;
      }
      turn.working = working(turn);
      if (!turn.working && !turn.closed) this.close(turn, "answered");
      saying ??= turn;
    }
    if (spoken && saying) this.speaker = saying.key;
  }

  /**
   * The turn a request or press belongs to: the one whose words the voice is
   * answering, else the open one; words left in a turn the first mate
   * already answered, or one a typed message or the call's end closed, go
   * on into a turn of their own.
   */
  private target(at: number): Turn {
    const open = this.open();
    const replying = this.replying();
    if (replying && this.unsentIn(replying)) return replying;
    if (open && this.unsentIn(open)) return open;
    const lastClosed = this.turns.findLast((turn) => turn.closed);
    if (lastClosed && this.unsentIn(lastClosed)) {
      if (lastClosed.closed === "quiet" || lastClosed.byVoice) return lastClosed;
      const into = open ?? this.newTurn(at);
      const moving = lastClosed.words.filter((word) => !word.sent);
      lastClosed.words = lastClosed.words.filter((word) => word.sent);
      into.words.unshift(...moving);
      for (const word of moving) if (!word.id.startsWith(PIECE)) this.items.set(word.id, into.key);
      return into;
    }
    return open ?? replying ?? this.newTurn(at);
  }

  /** Whether any turn a request could take words from holds words not yet sent. */
  private waiting(): boolean {
    const lastClosed = this.turns.findLast((turn) => turn.closed);
    return [this.replying(), this.open(), lastClosed].some((turn) => turn && this.unsentIn(turn));
  }

  /** The turn whose words the voice's current reply answers. */
  private replying(): Turn | undefined {
    return this.reply && !this.reply.speaksAnswer ? this.byKey(this.reply.turn) : undefined;
  }

  private unsentIn(turn: Turn): boolean {
    return turn.words.some((word) => !word.sent);
  }

  /** Marks a turn's unsent words sent and names them. */
  private send(turn: Turn): string[] {
    const took: string[] = [];
    for (const word of turn.words)
      if (!word.sent) {
        word.sent = true;
        took.push(word.id);
      }
    return took;
  }

  private close(turn: Turn, why: NonNullable<CallTurn["closed"]>, byVoice = false): void {
    turn.closed = why;
    turn.hearing = false;
    if (byVoice) turn.byVoice = true;
  }

  private open(): Turn | undefined {
    return this.turns.find((turn) => !turn.closed);
  }

  /** The open turn, or a new one; `captain` false when the voice speaks first. */
  private openOrNew(at: number, captain = true): Turn {
    const open = this.open();
    if (open) return open;
    const turn = this.newTurn(at);
    if (!captain) turn.byVoice = true;
    return turn;
  }

  private newTurn(at: number): Turn {
    const turn: Turn = {
      key: `${this.prefix}${++this.count}`,
      words: [],
      requests: [],
      presses: [],
      hearing: false,
      working: false,
      lastCaptainAt: at,
    };
    // A turn opened while the detector still hears the captain hears them.
    if (this.hearing) turn.hearing = true;
    this.turns.push(turn);
    return turn;
  }

  private byKey(key: string): Turn | undefined {
    return this.turns.find((turn) => turn.key === key);
  }

  private requestById(id: string): Request | undefined {
    for (const turn of this.turns) {
      const request = turn.requests.find((one) => one.id === id);
      if (request) return request;
    }
    return undefined;
  }
}

function working(turn: Turn): boolean {
  return turn.requests.some((request) => request.open);
}

function snapshot(turn: Turn): CallTurn {
  return {
    key: turn.key,
    words: turn.words.map((word): CallTurnWord => ({ ...word })),
    requests: turn.requests.map(({ id, ask, text, open }) => ({
      id,
      ...(ask ? { ask } : {}),
      text,
      open,
    })),
    presses: turn.presses.map((press) => ({ ...press })),
    hearing: turn.hearing,
    working: turn.working,
    ...(turn.voice ? { voice: { ...turn.voice } } : {}),
    ...(turn.answer !== undefined ? { answer: turn.answer } : {}),
    ...(turn.closed ? { closed: turn.closed } : {}),
  };
}

/**
 * Where each of the voice's replies starts and ends, from its audio
 * (docs/live-voice.md, "Turns"): a reply starts with the first audio or
 * words after the last one ended, and ends once its audio has played out,
 * at 24 kHz from its first piece, with `REPLY_GAP_MS` to spare.
 */
export class ReplyClock {
  private count = 0;
  private current: { id: string; playsUntil: number } | undefined;

  constructor(private readonly prefix: string) {}

  /** The reply now playing. */
  get reply(): string | undefined {
    return this.current?.id;
  }

  get deadline(): number | undefined {
    return this.current ? this.current.playsUntil + REPLY_GAP_MS : undefined;
  }

  /** A piece of the voice's audio of `bytes`; the events it starts. */
  audio(at: number, bytes: number): CallTurnEvent[] {
    const events = this.pass(at);
    const started = this.start(at, events);
    started.playsUntil = Math.max(started.playsUntil, at) + bytes / VOICE_BYTES_MS;
    return events;
  }

  /** Words of the voice; a reply whose words come before its audio starts with them. */
  said(at: number): CallTurnEvent[] {
    const events = this.pass(at);
    this.start(at, events);
    return events;
  }

  cut(at: number): CallTurnEvent[] {
    const events = this.pass(at);
    if (this.current) events.push({ at, kind: "reply-cut", reply: this.current.id });
    delete this.current;
    return events;
  }

  /** A reply whose audio played out by `at` ends. */
  pass(at: number): CallTurnEvent[] {
    const current = this.current;
    if (!current || at < current.playsUntil + REPLY_GAP_MS) return [];
    delete this.current;
    return [{ at, kind: "reply-end", reply: current.id }];
  }

  private start(at: number, events: CallTurnEvent[]): { id: string; playsUntil: number } {
    if (this.current) return this.current;
    const reply = { id: `${this.prefix}r${++this.count}`, playsUntil: at };
    this.current = reply;
    events.push({ at, kind: "reply-start", reply: reply.id });
    return reply;
  }
}

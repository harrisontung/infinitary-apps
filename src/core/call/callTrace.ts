import { createWriteStream, type WriteStream } from "node:fs";
import { mkdir, readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { isAlphaVersion } from "@shared/semver";
import { VOICE_INPUT_RATE } from "./voiceSession";

/**
 * The call-start trace (docs/live-voice.md, "The record and usage"): for the
 * first `TRACE_MS` of each call, and of each session a quiet call opens again,
 * one JSON line per event in a file of its own under the logs folder on the
 * first mate's computer. It keeps how loud each piece of the person's audio
 * was, what the speech detector read, the provider's events by type and time,
 * how many words were heard, written out while heard, and said, and how
 * long the card note was. It never keeps words or audio and is never sent
 * anywhere; files go after `TRACE_KEEP_MS`.
 */

/** How much of a call's start, or of a reopened session's, is traced. */
export const TRACE_MS = 20_000;
/** How long a trace file is kept. */
export const TRACE_KEEP_MS = 7 * 24 * 60 * 60_000;

const TRACE_FILE = /^call-.*\.jsonl$/;
/**
 * A piece's loudness: its RMS against full scale, in dB to a tenth; null for
 * digital silence, which has no finite level.
 */
export function pieceDb(pcm: Buffer): number | null {
  let sum = 0;
  let samples = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2) {
    const sample = pcm.readInt16LE(i) / 32_768;
    sum += sample * sample;
    samples += 1;
  }
  if (samples === 0 || sum === 0) return null;
  // Rounding a level just under full scale gives -0, which JSON writes as 0 but a reader compares apart.
  return Math.round(200 * Math.log10(Math.sqrt(sum / samples))) / 10 || 0;
}

/** How many words a transcript holds; the words themselves stay out of the trace. */
export function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/** Why a quiet call opened a new session. */
export type Reopened = "speech" | "work" | "move";

/** A provider event as a trace line names it: its type and the audio times it carries. */
export type ProviderEvent = { type: string; audioStartMs?: number; audioEndMs?: number };

/** One call's trace; every method writes nothing once its stretch has passed. */
export type CallTrace = {
  voice(model: { provider: string; id: string }): void;
  /** The first mate's computer told the window the call is live. */
  live(): void;
  card(note: { chars: number; sent: number }): void;
  /** A piece of the person's audio as it reached the first mate's computer. */
  piece(pcm: Buffer): void;
  /** The speech detector's highest score in the next piece it read. */
  score(score: number): void;
  provider(event: ProviderEvent): void;
  /**
   * A piece of one side's transcript. A side's pieces make one line, counted
   * when the other side speaks, the provider sends an event or the trace ends,
   * and timed by its first piece.
   */
  words(who: "heard" | "said", text: string): void;
  /** Words the provider is still writing out for the person's turn: one line each, by count. */
  hearing(text: string): void;
  /** A quiet call opened a new session; its audio starts at `fromAudioMs` of the call's. */
  session(why: Reopened, fromAudioMs: number): void;
  /** The call ended; resolves once the file holds every line. */
  end(why: string): Promise<void>;
};

export type CallTraces = { open(callId: string): CallTrace };

/** Traces that write nothing, where no logs folder is given. */
export const NO_TRACES: CallTraces = {
  open: () => ({
    voice() {},
    live() {},
    card() {},
    piece() {},
    score() {},
    provider() {},
    words() {},
    hearing() {},
    session() {},
    end: async () => {},
  }),
};

const round = (value: number) => Math.round(value * 1_000) / 1_000;

/** Deletes trace files older than `TRACE_KEEP_MS`; a file it cannot read or delete waits for the next look. */
export async function pruneCallTraces(dir: string, now = Date.now()): Promise<void> {
  const names = await readdir(dir).catch(() => [] as string[]);
  for (const name of names) {
    if (!TRACE_FILE.test(name)) continue;
    const path = join(dir, name);
    const changed = await stat(path).then(
      (info) => info.mtimeMs,
      () => undefined,
    );
    if (changed !== undefined && now - changed > TRACE_KEEP_MS) await unlink(path).catch(() => {});
  }
}

/**
 * The traces a build of `version` writes: alpha builds trace their calls and
 * every other build writes none, though each still deletes old traces.
 */
export function buildCallTraces(dir: string, version: string): CallTraces {
  return isAlphaVersion(version) ? callTraces(dir) : NO_TRACES;
}

/**
 * Traces written under `dir`. Opening a call's trace also prunes old ones, so
 * a computer that makes calls keeps no trace past its week; one that makes
 * none prunes them as the app starts (`openHomeCalls`).
 */
export function callTraces(dir: string, clock: () => number = Date.now): CallTraces {
  return {
    open(callId) {
      const startedAt = clock();
      const stamp = new Date(startedAt).toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
      const path = join(dir, `call-${stamp}-${callId.slice(0, 8)}.jsonl`);
      let stream: WriteStream | undefined;
      const opened = mkdir(dir, { recursive: true }).then(
        () => pruneCallTraces(dir, startedAt),
        () => {},
      );
      let from = startedAt;
      let pieces = 0;
      let scores = 0;
      let audioMs = 0;
      let ended = false;
      /** The side speaking now: its words so far stay in memory, and only their count is written. */
      let turn: { who: "heard" | "said"; at: number; text: string } | undefined;
      const write = (event: string, fields: Record<string, unknown> = {}, at = clock()) => {
        if (ended || at - from >= TRACE_MS) return;
        if (!stream) {
          stream = createWriteStream(path, { flags: "a" });
          // A trace that cannot be written never touches the call it traces.
          stream.on("error", () => {});
        }
        const line = `${JSON.stringify({ ms: at - from, event, ...fields })}\n`;
        const target = stream;
        void opened.then(() => target.write(line));
      };
      const count = () => {
        if (turn) write(turn.who, { words: wordCount(turn.text) }, turn.at);
        turn = undefined;
      };
      write("call");
      return {
        voice: (model) => write("voice", { provider: model.provider, model: model.id }),
        live: () => write("live"),
        card: (note) =>
          write("card", { chars: note.chars, sent: note.sent, cut: note.sent < note.chars }),
        piece(pcm) {
          const n = pieces++;
          const at = audioMs;
          audioMs += pcm.length / 2 / (VOICE_INPUT_RATE / 1_000);
          write("piece", { n, audioMs: Math.round(at), db: pieceDb(pcm) });
        },
        score: (score) => write("score", { n: scores++, score: round(score) }),
        provider(event) {
          count();
          write("provider", {
            type: event.type,
            ...(event.audioStartMs !== undefined ? { audioStartMs: event.audioStartMs } : {}),
            ...(event.audioEndMs !== undefined ? { audioEndMs: event.audioEndMs } : {}),
          });
        },
        words(who, text) {
          if (turn?.who !== who) count();
          const at = clock();
          if (ended || at - from >= TRACE_MS) return;
          if (!turn) turn = { who, at, text: "" };
          // Whole sentences, as Nova sends them, come without the space between.
          const spaced = /[.!?,]$/.test(turn.text) && /^\S/.test(text);
          turn.text += spaced ? ` ${text}` : text;
        },
        hearing: (text) => write("hearing", { words: wordCount(text) }),
        session(why, fromAudioMs) {
          count();
          const at = clock();
          from = at;
          write("session", { why, callMs: at - startedAt, fromAudioMs: Math.round(fromAudioMs) });
        },
        async end(why) {
          count();
          write("end", { why });
          ended = true;
          const target = stream;
          stream = undefined;
          if (!target) return;
          await opened;
          await new Promise<void>((resolve) => target.end(resolve));
        },
      };
    },
  };
}

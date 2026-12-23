import { expect, it, vi } from "vitest";
import { CALL_SETUP, FINISHES_LAST, MOVING_CALL_SETUP, WORK_TOOL } from "../prompts/liveVoiceCall";
import { GeminiVoiceStandIn } from "./geminiVoiceStandIn";
import { type Carry, openGeminiVoice, upsampler, type VoiceEvents } from "./voiceSession";

/**
 * INF-13679: OpenAI's voices take speech at 24 kHz and the window sends it
 * at 16, in pieces of any size.
 * The rule: the voice hears the same speech however it was cut into pieces.
 * Every way to cut twelve samples runs on the real code.
 */
it("turns 16 kHz speech into the same 24 kHz speech however it is cut", () => {
  const samples = [0, 300, -600, 900, 30_000, -30_000, 12, 7, -3, 0, 4_500, 4_800];
  const bytes = (values: readonly number[]) => {
    const pcm = Buffer.alloc(values.length * 2);
    for (const [i, value] of values.entries()) pcm.writeInt16LE(value, i * 2);
    return pcm;
  };
  // Three new samples for every two old ones, each on the line between its neighbors.
  const expected = [
    0, 200, 0, -600, 400, 10_600, 30_000, -10_000, -19_996, 12, 9, 4, -3, -1, 1_500, 4_500, 4_700,
  ];
  for (let cuts = 0; cuts < 2 ** (samples.length - 1); cuts++) {
    const faster = upsampler();
    const heard: Buffer[] = [];
    let piece: number[] = [];
    for (const [i, value] of samples.entries()) {
      piece.push(value);
      if ((cuts >> i) & 1 || i === samples.length - 1) {
        heard.push(faster(bytes(piece)));
        piece = [];
      }
    }
    const made = Buffer.concat(heard);
    expect([...new Int16Array(made.buffer, made.byteOffset, made.length / 2)]).toEqual(expected);
  }
});

/**
 * INF-14723: Google ends a Gemini Live audio session at 15 minutes unless it
 * was opened with context window compression, so a call stopped there. The
 * stand-in keeps that limit, shortened to a third of a second.
 */
it("keeps a Gemini call going past the length Google ends an uncompressed audio session at", async () => {
  const standIn = new GeminiVoiceStandIn();
  standIn.sessionMs = 300;
  const url = await standIn.start();
  const closed: string[] = [];
  const quiet = () => {};
  const events: VoiceEvents = {
    audio: quiet,
    cut: quiet,
    heard: quiet,
    said: quiet,
    work: quiet,
    usage: quiet,
    closed: (how) => closed.push(how),
  };
  const session = await openGeminiVoice({
    url,
    model: "gemini-live-1",
    token: "one-session-token",
    setup: CALL_SETUP,
    events,
  });
  try {
    // A tenth of a second of a steady tone each tenth of a second, as the window sends speech, for three times the limit.
    const speech = Buffer.alloc(3_200);
    for (let i = 0; i < speech.length; i += 2) speech.writeInt16LE(900, i);
    for (let piece = 0; piece < 9; piece += 1) {
      session.sendAudio(speech);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(closed).toEqual([]);
    expect(standIn.sessions).toHaveLength(1);
    expect(standIn.sessions[0]?.closed).toBeUndefined();
    expect(standIn.sessions[0]?.heard).toBe(9);
  } finally {
    session.close();
    await standIn.stop();
  }
});

// INF-15560: the captain chose a typed flag on the work tool saying a request finishes the last one.
it("declares a Gemini voice's flag that a request finishes the last one, and passes it on with the request", async () => {
  const standIn = new GeminiVoiceStandIn();
  const url = await standIn.start();
  const work: Parameters<VoiceEvents["work"]>[0][] = [];
  const quiet = () => {};
  const session = await openGeminiVoice({
    url,
    model: "gemini-live-1",
    token: "one-session-token",
    setup: CALL_SETUP,
    events: {
      audio: quiet,
      cut: quiet,
      heard: quiet,
      said: quiet,
      work: (asked) => work.push(asked),
      usage: quiet,
      closed: quiet,
    },
  });
  try {
    const setup = standIn.sessions[0]?.setup as {
      tools: { functionDeclarations: { parameters: Record<string, unknown> }[] }[];
    };
    expect(setup.tools[0]?.functionDeclarations[0]?.parameters).toMatchObject({
      properties: {
        finishes_last: {
          type: "BOOLEAN",
          description: WORK_TOOL.parameters[FINISHES_LAST]?.description,
        },
      },
      required: ["request"],
    });

    const first = standIn.askForWork("Show me the next.");
    const whole = standIn.askForWork("Show me the next important card.", true);
    await vi.waitFor(() => expect(work).toHaveLength(2));
    expect(work).toEqual([
      { id: first, request: "Show me the next." },
      { id: whole, request: "Show me the next important card.", finishesLast: true },
    ]);
  } finally {
    session.close();
    await standIn.stop();
  }
});

/**
 * INF-16675: Gemini 3.1 Live's tool calls hold its speech until their result,
 * and it answered "File a task…" with "Got it. I'll file that request." and
 * called nothing. Only such a voice is told to call first, in a call's first
 * session and in one opened partway through it, before what the call carried.
 */
it("tells only a Gemini voice whose calls hold its speech to call before it speaks", async () => {
  const standIn = new GeminiVoiceStandIn();
  const url = await standIn.start();
  const quiet = () => {};
  const events: VoiceEvents = {
    audio: quiet,
    cut: quiet,
    heard: quiet,
    said: quiet,
    work: quiet,
    usage: quiet,
    closed: quiet,
  };
  const told = async (model: string, carry?: Carry) => {
    const session = await openGeminiVoice({
      url,
      model,
      token: "one-session-token",
      setup: MOVING_CALL_SETUP,
      events,
      ...(carry ? { carry } : {}),
    });
    session.close();
    const setup = standIn.sessions.at(-1)?.setup as {
      systemInstruction: { parts: { text: string }[] };
    };
    return setup.systemInstruction.parts[0]?.text ?? "";
  };
  const callFirst = `${MOVING_CALL_SETUP.instructions}\n\n${MOVING_CALL_SETUP.callFirst}`;
  try {
    expect(await told("gemini-3.1-flash-live-preview")).toBe(callFirst);
    for (const model of ["gemini-2.5-flash-native-audio-latest", "gemini-live-1"])
      expect(await told(model)).toBe(MOVING_CALL_SETUP.instructions);

    const retold = await told("gemini-3.1-flash-live-preview", {
      said: [{ role: "USER", text: "Rename the docs task." }],
      card: 'Title: "Docs for the new board".',
    });
    expect(retold.startsWith(callFirst)).toBe(true);
    expect(retold).toContain("Captain: Rename the docs task.");
    expect(retold).toContain('Title: "Docs for the new board".');
    const resumed = await told("gemini-3.1-flash-live-preview", { resume: "handle", said: [] });
    expect(resumed.startsWith(callFirst)).toBe(true);
  } finally {
    await standIn.stop();
  }
});

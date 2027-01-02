import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ALREADY_UNDER_WAY, CALL_SETUP, wholeResult } from "../prompts/liveVoiceCall";
import { appendPieces, openGptLiveVoice } from "./gptLiveVoice";
import { HeardTurns } from "./heardTurns";
import { openSocket, type VoiceSession } from "./voiceSession";
import { VoiceStandIn } from "./voiceStandIn";

/**
 * INF-13679: a request spoken to GPT-Live is started once, in the captain's
 * own words. GPT-Live marks the moment it needs work and says nothing of
 * what was asked, and takes at most 500 tokens in one append.
 */

let standIn: VoiceStandIn;
let session: VoiceSession;
let work: { id: string; request: string }[];
let spoken: Buffer[];
let heardFrom: string;

beforeEach(async () => {
  standIn = new VoiceStandIn();
  await standIn.start();
  work = [];
  spoken = [];
  heardFrom = "";
  const quiet = () => {};
  session = await openGptLiveVoice({
    socket: openSocket(`${standIn.openAi}/live/sessions`, {}),
    model: "gpt-live-1.1",
    setup: CALL_SETUP,
    events: {
      audio: (pcm) => spoken.push(pcm),
      cut: quiet,
      heard: (text) => {
        heardFrom += text;
      },
      said: quiet,
      work: (call) => work.push(call),
      usage: quiet,
      closed: quiet,
    },
  });
});

afterEach(async () => {
  session.close();
  await standIn.stop();
});

const requests = () => work.map((call) => call.request);
const told = () =>
  standIn.received
    .filter((message) => message.type === "session.commentary.append")
    .map((message) => message.content);

it("starts one request when the voice marks the same words twice, and tells it the work is under way", async () => {
  standIn.askForWork("Merge the footer fix.");
  await vi.waitFor(() => expect(requests()).toEqual(["Merge the footer fix."]), {
    timeout: 4_000,
  });
  const again = standIn.markAgain();
  const note = await vi.waitFor(
    () => {
      const found = standIn.received.find((message) => message.delegation_id === again);
      if (!found) throw new Error("the second mark was never answered");
      return found;
    },
    { timeout: 4_000 },
  );
  expect(note).toMatchObject({ type: "session.thinking.append", content: ALREADY_UNDER_WAY });
  expect(requests()).toEqual(["Merge the footer fix."]);
});

// A real GPT-Live call lost a request whose answer an earlier result took the place of.
it("tells an earlier result only once the voice has taken up what the captain is asking", async () => {
  standIn.askForWork("Start a fix for this one.");
  await vi.waitFor(() => expect(work).toHaveLength(1), { timeout: 4_000 });
  standIn.captainSays("How many tasks are open?");
  await vi.waitFor(() => expect(heardFrom).toContain("How many"), { timeout: 4_000 });
  session.sendResult(work[0]?.id ?? "", "The fix is under way.", true);
  // Longer than the pause after which an answer that marks nothing counts as over.
  await new Promise((done) => setTimeout(done, 1_500));
  expect(told()).toEqual([]);
  standIn.markAgain();
  await vi.waitFor(() => expect(told()).toEqual([wholeResult("The fix is under way.")]), {
    timeout: 1_000,
  });
  await vi.waitFor(
    () => expect(requests()).toEqual(["Start a fix for this one.", "How many tasks are open?"]),
    { timeout: 4_000 },
  );
});

// A real GPT-Live call stayed silent at a question asked over work under way, then guessed its answer.
it("starts the work itself when the voice lets the captain's words pass, then tells each result in order", async () => {
  standIn.askForWork("Start a fix for this one.");
  await vi.waitFor(() => expect(work).toHaveLength(1), { timeout: 4_000 });
  standIn.captainSays("How many tasks are open?");
  await vi.waitFor(() => expect(heardFrom).toContain("How many"), { timeout: 4_000 });
  const id = work[0]?.id ?? "";
  session.sendResult(id, "The fix is under way.", true);
  session.sendResult(id, "It has its own branch.", true);
  await vi.waitFor(
    () =>
      expect(told()).toEqual(["The fix is under way.", "It has its own branch."].map(wholeResult)),
    { timeout: 6_000 },
  );
  expect(requests()).toEqual(["Start a fix for this one.", "How many tasks are open?"]);
  session.sendResult(work[1]?.id ?? "", "Three tasks are open.", true);
  await vi.waitFor(() => expect(told()).toHaveLength(3), { timeout: 6_000 });
  // OpenAI knows only the ids of marks it made itself.
  expect(
    standIn.received.findLast((message) => message.type === "session.commentary.append"),
  ).toMatchObject({ content: wholeResult("Three tasks are open."), delegation_id: null });
}, 15_000);

it("waits for the captain to finish a long request before it starts that work itself", async () => {
  standIn.askForWork("Start a fix for this one.");
  await vi.waitFor(() => expect(work).toHaveLength(1), { timeout: 4_000 });
  standIn.captainSays("Move");
  await vi.waitFor(() => expect(heardFrom).toContain("Move"), { timeout: 4_000 });
  session.sendResult(work[0]?.id ?? "", "The fix is under way.", true);
  // One word each 400 ms, as slow speech arrives, goes on past the four seconds a result waits.
  for (const word of "the dark mode task first then rename it and tell me who has it".split(" ")) {
    standIn.captainSays(` ${word}`);
    await new Promise((done) => setTimeout(done, 400));
  }
  expect(told()).toEqual([]);
  await vi.waitFor(() => expect(told()).toEqual([wholeResult("The fix is under way.")]), {
    timeout: 4_000,
  });
  expect(requests()).toEqual([
    "Start a fix for this one.",
    "Move the dark mode task first then rename it and tell me who has it",
  ]);
}, 40_000);

/** One piece of a Live transcript as OpenAI sends it, at its place on the session's timeline. */
const piece = (side: "input" | "output", delta: string, start_ms: number, end_ms: number) => ({
  type: `session.${side}_transcript.delta`,
  delta,
  start_ms,
  end_ms,
});

// INF-15956: in a call replay GPT-Live marked "Remind me tomorrow morning" and
// its "Sure, setting … that now." ran on over the captain's "to check the
// release notes", which never reached work. These are that session's own messages.
it("starts work on words the captain adds while the voice finishes what it was saying", async () => {
  standIn.replays([
    piece("input", " Remind", 45_800, 46_000),
    piece("input", " me", 46_000, 46_200),
    piece("input", " tomorrow", 46_400, 46_600),
    piece("input", " morning", 46_800, 47_000),
    {
      type: "session.delegation.created",
      offset_ms: 47_000,
      delegation: { id: "item_Ewzd7gBg4ypC01lDqNIkM", type: "delegation", target: "client" },
    },
    piece("output", " Sure,", 47_200, 47_400),
    piece("output", " setting", 47_600, 47_800),
  ]);
  await vi.waitFor(() => expect(requests()).toEqual(["Remind me tomorrow morning"]), {
    timeout: 4_000,
  });
  standIn.replays([
    piece("input", " to", 48_400, 48_600),
    piece("input", " check", 48_600, 48_800),
    piece("input", " the", 48_800, 49_000),
    piece("input", " release", 49_200, 49_400),
    piece("input", " notes", 49_600, 49_800),
    piece("output", " that now", 49_800, 50_000),
    piece("output", ".", 50_000, 50_200),
  ]);
  await vi.waitFor(() => expect(heardFrom).toContain(" notes"), { timeout: 4_000 });
  session.sendResult(work[0]?.id ?? "", "Your reminder is set for tomorrow morning.", true);
  await vi.waitFor(
    () => expect(requests()).toEqual(["Remind me tomorrow morning", "to check the release notes"]),
    { timeout: 6_000 },
  );
}, 15_000);

it("keeps the session moving before the microphone starts, and takes none of its silence for speech", async () => {
  // The stand-in answers each piece of audio with silence, as OpenAI does.
  await vi.waitFor(
    () =>
      expect(
        standIn.received.filter((message) => message.type === "session.input_audio.append").length,
      ).toBeGreaterThanOrEqual(3),
    { timeout: 4_000 },
  );
  standIn.say("On it.");
  await vi.waitFor(() => expect(spoken).toHaveLength(1), { timeout: 4_000 });
  expect(spoken[0]?.some((byte) => byte !== 0)).toBe(true);
});

it("says a result while the captain's microphone is muted", async () => {
  // The microphone's last piece before the mute; from then on it sends nothing.
  session.sendAudio(Buffer.alloc(3_200));
  session.sendResult("missed-0", "The footer fix is in.", true);
  await vi.waitFor(() => expect(told()).toHaveLength(1), { timeout: 4_000 });
  await vi.waitFor(() => expect(spoken).toHaveLength(1), { timeout: 4_000 });
  expect(spoken[0]?.some((byte) => byte !== 0)).toBe(true);
});

/** A conversation as the transcript gives it: who, the words, and when they start and end. */
function conversation(...turns: ["captain" | "voice", string, number, number][]): HeardTurns {
  const heard = new HeardTurns();
  for (const [who, text, start, end] of turns) heard.add(who, text, start, end);
  return heard;
}

it("reads a request as the captain's words since the voice last told them something", () => {
  const heard = conversation(
    ["captain", "Can you hear me?", 0, 900],
    ["voice", "Loud and clear, go ahead.", 1_200, 2_400],
    ["captain", "Start a fix", 4_000, 4_800],
    ["voice", "Mm-hmm.", 4_900, 5_100],
    ["captain", "for the sign-in card.", 6_000, 7_000],
  );
  expect(heard.take(7_100)).toBe("Start a fix for the sign-in card.");
});

it("keeps the captain's answer to a question with what they first asked", () => {
  const heard = conversation(
    ["captain", "Rename the task.", 0, 900],
    ["voice", "Sure, what should I call it?", 1_200, 2_400],
    ["captain", "Fix the footer.", 4_000, 4_800],
  );
  expect(heard.take(5_000)).toBe("Rename the task. Fix the footer.");
});

it("leaves out small talk the voice has answered", () => {
  const heard = conversation(
    ["captain", "Hang on a second.", 1_400, 2_400],
    ["voice", "Sure.", 2_600, 3_000],
    ["captain", "Approve this.", 5_400, 6_000],
  );
  expect(heard.take(6_200)).toBe("Approve this.");
});

// INF-15982: in the call replay's Call 7 GPT-Live said only "Mm." 1.6 s into
// the captain's pause and marked nothing, and the request it marked after the
// rest of their words held only the rest.
it("keeps the captain's words before a listening sound made later in their pause", () => {
  const heard = conversation(
    ["voice", " The sign-in fix is now first on the list.", 36_200, 38_000],
    ["captain", " Remind", 42_000, 42_200],
    ["captain", " me", 42_200, 42_400],
    ["captain", " tomorrow", 42_600, 42_800],
    ["captain", " morning", 43_000, 43_200],
    ["voice", " Mm.", 44_800, 45_000],
    ["captain", " to", 48_200, 48_400],
    ["captain", " check the", 48_400, 48_600],
    ["captain", " release", 48_800, 49_000],
    ["captain", " notes", 49_400, 49_600],
  );
  expect(heard.take(49_600)).toBe("Remind me tomorrow morning to check the release notes");
});

// GPT-Live began "I picked warm dark …" while the captain was still saying
// "Wait, say that again?", a replay's own pieces: that answers them.
it("counts a sentence the voice began over the captain's words as its answer to them", () => {
  const heard = conversation(
    ["voice", " Warm", 12_200, 12_400],
    ["voice", " dark's", 12_600, 12_800],
    ["voice", " picked,", 13_000, 13_200],
    ["voice", " and", 13_400, 13_600],
    ["voice", " I've", 13_800, 14_000],
    ["voice", " closed", 14_000, 14_200],
    ["voice", " that", 14_400, 14_600],
    ["voice", " card.", 14_600, 14_800],
    ["captain", " Wait, say", 19_400, 19_600],
    ["captain", " that", 19_600, 19_800],
    ["voice", " I picked", 19_600, 19_800],
    ["captain", " again", 19_800, 20_000],
    ["captain", "?", 20_000, 20_200],
    ["voice", " warm", 20_000, 20_200],
    ["voice", " dark", 20_200, 20_400],
  );
  expect(heard.answered(20_200)).toBe(true);
});

// GPT-Live was cut off at "Got it, putting it" by the captain saying a
// request again, and answered "On it." with no mark, a replay's own pieces.
it("begins a sentence at a capital letter after one the captain cut off", () => {
  const heard = conversation([
    "captain",
    " Important card, move the sign-in fix to the top of the list",
    6_400,
    9_200,
  ]);
  heard.take(9_200);
  for (const [who, text, start, end] of [
    ["voice", " Got", 9_400, 9_600],
    ["voice", " it,", 9_600, 9_800],
    ["voice", " putting", 10_000, 10_200],
    ["voice", " it", 10_200, 10_400],
    ["captain", " Move the sign-in fix to the top of the list", 10_800, 13_000],
    ["voice", " On it", 13_000, 13_200],
    ["voice", ".", 13_200, 13_400],
  ] as const)
    heard.add(who, text, start, end);
  expect(heard.answered(13_000)).toBe(true);
});

it("keeps words said right after a request for the next one", () => {
  const heard = conversation(["captain", "Merge the footer fix.", 0, 1_000]);
  expect(heard.take(1_000)).toBe("Merge the footer fix.");
  heard.add("captain", " Wait, the sign-in one.", 1_200, 2_000);
  expect(heard.take(2_100)).toBe("Wait, the sign-in one.");
});

/**
 * The rule: no word the captain said is ever in two requests, so no request
 * starts twice. Every order of up to six events runs on the real code: the
 * captain speaks on, after a pause or later, the voice answers, asks, replies
 * as they stop or listens later in their pause, and it marks now or a moment
 * late.
 */
it("puts no word of the captain's in two requests, whatever the order of speech and marks", () => {
  const EVENTS = [
    "on",
    "pause",
    "later",
    "answers",
    "asks",
    "replies",
    "listens",
    "mark",
    "late mark",
  ] as const;
  let orders = 0;
  const run = (events: readonly (typeof EVENTS)[number][]) => {
    const heard = new HeardTurns();
    const taken: string[] = [];
    let at = 0;
    let words = 0;
    for (const event of events) {
      if (event === "mark" || event === "late mark") {
        const request = heard.take(event === "mark" ? at : at - 1_000);
        if (request) taken.push(...request.split(/\s+/));
        continue;
      }
      const start =
        at + (event === "on" || event === "replies" ? 100 : event === "later" ? 3_000 : 1_500);
      at = start + 400;
      if (event === "on" || event === "pause" || event === "later")
        heard.add("captain", ` w${words++}`, start, at);
      else if (event === "answers") heard.add("voice", "It is on your screen now.", start, at);
      else if (event === "asks") heard.add("voice", "Which of the two cards?", start, at);
      else if (event === "replies") heard.add("voice", "Sure.", start, at);
      else heard.add("voice", "Mm-hmm.", start, at);
    }
    orders += 1;
    if (new Set(taken).size !== taken.length)
      throw new Error(`${events.join(", ")} took a word twice: ${taken.join(" ")}`);
  };
  const every = (events: (typeof EVENTS)[number][]) => {
    run(events);
    if (events.length < 6) for (const event of EVENTS) every([...events, event]);
  };
  every([]);
  expect(orders).toBe((9 ** 7 - 1) / 8);
});

/**
 * The rule: a result sent in pieces is the whole result, in pieces the voice
 * takes. Every text of up to seven characters from one of each kind the cut
 * looks at runs on the real code, at every limit from the largest character
 * to the whole text.
 */
it("cuts a result into pieces that fit and join back to it exactly", () => {
  const CHARACTERS = ["a", " ", ".", "é", "漢", "🚀"];
  let texts = 0;
  const every = (text: string, left: number) => {
    texts += 1;
    for (let limit = 4; limit <= 12; limit++) {
      const pieces = appendPieces(text, limit);
      if (
        pieces.join("") !== text ||
        pieces.some((piece) => piece === "" || Buffer.byteLength(piece) > limit)
      )
        throw new Error(`"${text}" at ${limit}: ${JSON.stringify(pieces)}`);
    }
    if (left > 0) for (const character of CHARACTERS) every(text + character, left - 1);
  };
  every("", 7);
  expect(texts).toBe((6 ** 8 - 1) / 5);
});

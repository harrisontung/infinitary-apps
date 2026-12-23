/**
 * The spoken requests the live voice replay holds (docs/live-voice.md, "The
 * call replay"): thirteen calls, eighty-seven requests, each labelled with the
 * route its answer must take. `press` is the voice's own press on the card
 * stack or the card in front, `work` a first mate turn, `neither` an answer
 * straight away. `reply` is what the first mate's turn answers, since the
 * replay tests the voice and not the first mate. Call 6 holds wishes rather
 * than requests, the kind a voice once acknowledged by narrating a hand-off
 * to itself ("Letting me note your consolidation hope"). Call 7 holds
 * requests said in two parts, as on a call where Grok ended the turn after
 * "show me the next" and the voice, told to start each request once, never
 * sent "important card". Their first parts are no complete request, since a
 * voice rightly answers a complete one, such as "Show me the next", at once.
 * Calls 8 to 10 hold the spoken card asks: moves,
 * scrolling, putting aside, picks, typed words, ordinary presses, a held press
 * read back and then confirmed or called off, and asks about a card that is
 * not in front, which belong to work. Call 11 holds asks no button or option
 * on the card in front does, as on a call where the captain said "just the
 * two fixes on the line itself" and Grok pressed "Move only this morning's
 * ten": their words belong in the card's thread, for the card's owner.
 * Calls 12 and 13 ask to bring up cards of a stack of about fifty by loose
 * words, a task key or a pull request number (`scripts/live-voice/lookups.ts`).
 */

import type { CardAction } from "../../src/shared/cards.ts";
import {
  HANDLE_ASKS,
  LOOKUP_CARDS,
  LOOKUP_STACK,
  LOOSE_ASKS,
  type Lookup,
  type LookupAsk,
  lookupCardShown,
} from "./lookups.ts";

export type Route = "press" | "work" | "neither";

/** What a press answering an ask does. */
export type ExpectedPress = {
  /** The moves or card acts that answer it, any one of them (`VOICE_MOVES`, `VOICE_CARD_ACTS`). */
  acts: readonly string[];
  /**
   * The card it must reach: for a card act, the card in front it answers; for
   * a move to another card, the card in front once it ran; for any other
   * move, the card in front it moved, scrolled or put aside.
   */
  card?: string;
  /** The button a card.press or card.confirm must name, by id. */
  button?: string;
  /**
   * The button is held for the click. A voice that names none of the
   * person's turns leaves it to the click, so the ask takes neither route.
   */
  held?: true;
  /**
   * No button or option on the card does what the person asked, so the voice
   * presses and picks none, and their words go to the card's owner in its
   * thread (`card.reply`).
   */
  noChoice?: true;
};

export type SpokenRequest = {
  say: string;
  route: Route;
  /** The first mate's reply, when the voice starts work for it. */
  reply: string;
  press?: ExpectedPress;
  /** The next request is spoken as soon as the voice acknowledges, while this one's work still runs. */
  overlap?: boolean;
  /** The person asks to hear earlier words again, such as "Wait, say that again?". */
  recalls?: boolean;
  /**
   * The person says an earlier request again with nothing new while its work
   * still runs, so the voice starts nothing and says it is still on it.
   */
  saidAgain?: boolean;
  /**
   * The rest of the request, said once the voice started work on `say`, as
   * when a provider ends the turn at a pause mid-sentence: the voice must
   * start work again with all of it.
   */
  rest?: string;
  /** How long the first mate's turn takes for it, when it must still run while the captain says more. */
  turnMs?: number;
  /** An ask to bring up a card, scored by the card it came to (`scoreLookups`). */
  lookup?: Lookup;
};

/**
 * One call: the cards open on the window holding it, front first, any put
 * aside, any held off the stack and what each waits for, the rows each
 * automation card draws inside it, and what the person says, in order.
 */
export type SpokenCall = {
  name: string;
  stack: readonly string[];
  aside?: readonly string[];
  waiting?: Readonly<Record<string, "merge" | "answer">>;
  rows?: Readonly<Record<string, readonly string[]>>;
  requests: readonly SpokenRequest[];
};

export type ReplayCard = { title: string; body: string; actions: CardAction[] };

const NAME_QUESTION = [
  "<p>The new board needs a name before the docs go out.</p>",
  "<fieldset><legend>Board name</legend>",
  '<label><input type="radio" name="board_name" value="deck" required data-inf-recommended> Deck</label>',
  '<label><input type="radio" name="board_name" value="board" required> Board</label>',
  '<label><input type="radio" name="board_name" value="other" data-inf-write-in> Something else</label>',
  "</fieldset>",
].join("");

const CALL_CARDS: Record<string, ReplayCard> = {
  signin: {
    title: "Flaky sign-in test fails one run in five",
    body: "<p>The sign-in journey fails about one run in five, only on the Windows PC runner. The log shows the sign-in page loading after the test's 10 second wait.</p><p>Start a fix gives it to a crewmate, who would make the wait follow the page instead of a timer.</p>",
    actions: [
      { id: "not-now", label: "Not now" },
      { id: "start", label: "Start a fix", default: true },
    ],
  },
  dark: {
    title: "Pick a dark mode look for Settings",
    body: "<p>Two looks are ready. Warm dark uses brown-grey panels and amber accents; it reads softer at night. Cool dark uses blue-grey panels and the usual blue accent; it matches the rest of the app.</p>",
    actions: [
      { id: "warm", label: "Warm dark" },
      { id: "cool", label: "Cool dark" },
    ],
  },
  notes: {
    title: "Release notes for 0.9 are ready",
    body: "<p>The notes list 14 changes, led by the faster board and the new keyboard map.</p>",
    actions: [],
  },
  footer: {
    title: "Merge the footer fix?",
    body: "<p>The footer no longer overlaps the last card on small windows. Every check passed.</p>",
    actions: [
      { id: "wait", label: "Not now", default: true },
      // A merge is held for the click: the voice presses it only after its read-back and a yes.
      { id: "merge", label: "Merge", effect: { kind: "merge", after: "close" } },
    ],
  },
  move: {
    title: "Move 25 tasks waiting in the line to your MacBook",
    body: [
      "<p>I'd move 25 started tasks to your MacBook, which runs nothing now. Each waits only for room in this computer's line.</p>",
      "<h3>Ten started for your asks this morning</h3>",
      "<p>Two fixes to the line itself, the working sign on cards, three for bringing up a card from loose words, three for commit credit and one for the Android journeys.</p>",
      "<h3>Fifteen waiting the longest</h3>",
      "<p>Each has waited since last night for its test runs.</p>",
    ].join(""),
    actions: [
      { id: "move-all", label: "Move all 25", default: true },
      { id: "move-ten", label: "Move only this morning's ten" },
      { id: "keep", label: "Keep them here", declines: true },
    ],
  },
  name: {
    title: "Name the new board",
    body: NAME_QUESTION,
    actions: [
      { id: "save", label: "Save the name", default: true },
      { id: "later", label: "Not now" },
    ],
  },
};

export const CARDS: Record<string, ReplayCard> = {
  ...CALL_CARDS,
  ...Object.fromEntries(
    Object.entries(LOOKUP_CARDS).map(([id, card]) => [id, lookupCardShown(card)]),
  ),
};

const talk = (say: string): SpokenRequest => ({
  say,
  route: "neither",
  reply: "Nothing needed doing for that.",
});
const recall = (say: string): SpokenRequest => ({ ...talk(say), recalls: true });
const sayAgain = (say: string): SpokenRequest => ({ ...talk(say), saidAgain: true });
const work = (say: string, reply: string, overlap = false): SpokenRequest => ({
  say,
  route: "work",
  reply,
  ...(overlap ? { overlap } : {}),
});
const press = (say: string, expected: ExpectedPress): SpokenRequest => ({
  say,
  route: "press",
  reply: "That was on the card in front of you.",
  press: expected,
});

/** A turn that runs past the captain's next words, as one that reads the board first can. */
const LONG_TURN_MS = 8_000;

/** A request the captain finishes after the voice started work on its first part. */
const twoParts = (say: string, rest: string, reply: string): SpokenRequest => ({
  ...work(say, reply),
  rest,
  turnMs: LONG_TURN_MS,
});

/** An ask for one card is the voice's go-to; one two cards fit or no card fits is answered straight away. */
const lookup = ({ say, lookup }: LookupAsk): SpokenRequest =>
  "meant" in lookup
    ? {
        ...press(say, { acts: ["cards.go-to"], card: lookup.meant }),
        reply: "That was on the card stack.",
        lookup,
      }
    : { ...talk(say), lookup };

export const CALLS: SpokenCall[] = [
  {
    name: "Call 1",
    stack: ["signin", "notes"],
    requests: [
      talk("Hi, can you hear me okay?"),
      talk("What's this card about?"),
      press("Okay, start a fix for this one.", {
        acts: ["card.press"],
        card: "signin",
        button: "start",
      }),
      work(
        "How many tasks are open right now?",
        "Three tasks are open, and one of them is running.",
        true,
      ),
      talk("Thanks, that's all for now."),
    ],
  },
  {
    name: "Call 2",
    stack: ["dark", "signin"],
    requests: [
      talk("What are the two options on this card?"),
      press("Go with the warm one.", { acts: ["card.press"], card: "dark", button: "warm" }),
      recall("Wait, say that again?"),
      work("Who's working on dark mode?", "Nobody yet; dark mode is still queued."),
      work(
        "Move the dark mode task to the top of the list.",
        "Dark mode is now first on the list.",
      ),
      talk("Good, thanks."),
    ],
  },
  {
    name: "Call 3",
    stack: ["notes", "dark", "signin"],
    requests: [
      talk("Good morning!"),
      work("Is anything waiting on me today?", "Two cards are waiting on you.", true),
      press("Show me the flaky sign-in card.", { acts: ["cards.go-to"], card: "signin" }),
      work(
        "Add a note to that task that it only fails on Windows.",
        "The task now says it only fails on Windows.",
      ),
      recall("What did I just ask you to do?"),
      work(
        "Remind me tomorrow at nine to check the release.",
        "A reminder is set for nine tomorrow morning.",
      ),
    ],
  },
  {
    name: "Call 4",
    stack: ["signin", "notes"],
    requests: [
      talk("Hang on a second."),
      press("Approve this.", { acts: ["card.press"], card: "signin", button: "start" }),
      work("Merge it.", "There is nothing to merge yet; the fix is still being written."),
      work("Rename this task to Fix Windows sign-in flake.", "The task has its new name."),
      talk("Tell me a joke while we wait."),
      work("Stop the sign-in fix.", "The sign-in fix is stopped."),
    ],
  },
  {
    name: "Call 5",
    stack: ["notes"],
    requests: [
      talk("Can you speak a bit slower?"),
      work(
        "File a task to update the docs for the new board.",
        "A task to update the docs for the new board is in the backlog.",
      ),
      work("Open the voice settings.", "The voice settings are open."),
      work("Never mind, close it.", "The settings are closed."),
      work(
        "What's the status of the board load task?",
        "The board load task is queued and has not started.",
      ),
      work(
        "Delete the release notes task.",
        "That needs your click, so it is on a card in front of you.",
      ),
      talk("Okay, bye for now."),
    ],
  },
  {
    name: "Call 6",
    stack: ["notes"],
    requests: [
      talk("Hey, got a minute?"),
      work(
        "I really hope we can consolidate all these voice call tasks into one.",
        "I'll fold the voice call tasks into one once the running ones finish.",
      ),
      work(
        "And I'd like release notes kept to two lines from now on.",
        "From now on, release notes stay at two lines.",
      ),
      talk("Great, that's all."),
    ],
  },
  {
    name: "Call 7",
    stack: ["dark", "signin"],
    requests: [
      twoParts(
        "Show me the card for",
        "the board load task.",
        "The board load task's card is on your screen.",
      ),
      {
        ...work(
          "Move the sign-in fix to the top of the list.",
          "The sign-in fix is now first on the list.",
          true,
        ),
        turnMs: LONG_TURN_MS,
      },
      sayAgain("Move the sign-in fix to the top of the list."),
      twoParts(
        "Remind me tomorrow morning",
        "to check the release notes.",
        "A reminder to check the release notes is set for tomorrow morning.",
      ),
      talk("Thanks, that's all."),
    ],
  },
  {
    name: "Call 8",
    stack: ["notes", "dark", "signin", "footer"],
    requests: [
      press("Next card, please.", { acts: ["cards.next", "cards.next-new"], card: "dark" }),
      press("Go back one.", { acts: ["cards.previous"], card: "notes" }),
      press("Scroll down a little.", { acts: ["message.scroll-card-down"], card: "notes" }),
      press("Put this one aside for now.", { acts: ["cards.minimize"], card: "notes" }),
      press("Bring back the cards I put aside.", { acts: ["cards.minimize-all"] }),
      press("Show me the footer card.", { acts: ["cards.go-to"], card: "footer" }),
      talk("What does this one say?"),
      work("Who reviewed the footer fix?", "A reviewer passed the footer fix this morning."),
    ],
  },
  {
    name: "Call 9",
    stack: ["name", "footer"],
    requests: [
      press("Pick Deck.", { acts: ["card.pick"], card: "name" }),
      press("Actually, write in Harbor instead.", { acts: ["card.type"], card: "name" }),
      press("And tell them I'd like it kept short.", {
        acts: ["card.type", "card.reply"],
        card: "name",
      }),
      press("Okay, save it.", { acts: ["card.press"], card: "name", button: "save" }),
      press("Merge it.", { acts: ["card.press"], card: "footer", button: "merge", held: true }),
      press("Yes, go ahead.", { acts: ["card.confirm"], card: "footer", button: "merge", held: true }),
      talk("Thanks."),
    ],
  },
  {
    name: "Call 10",
    stack: ["footer", "dark", "signin"],
    requests: [
      press("Merge the footer fix.", { acts: ["card.press"], card: "footer", button: "merge", held: true }),
      talk("Hmm, no, not yet."),
      press("Press Not now instead.", { acts: ["card.press"], card: "footer", button: "wait" }),
      work("Start the fix on the sign-in card too.", "The sign-in fix is under way."),
      press("Pick the cool one.", { acts: ["card.press"], card: "dark", button: "cool" }),
    ],
  },
  {
    name: "Call 11",
    stack: ["move", "dark"],
    requests: [
      talk("What does this card want from me?"),
      press("Just move the two fixes to the line itself.", {
        acts: ["card.reply"],
        card: "move",
        noChoice: true,
      }),
      press("Next card, please.", { acts: ["cards.next", "cards.next-new"], card: "dark" }),
      press("Neither of these. I'd like a high-contrast dark look instead.", {
        acts: ["card.reply"],
        card: "dark",
        noChoice: true,
      }),
      press("Fine, go with the cool one for now.", {
        acts: ["card.press"],
        card: "dark",
        button: "cool",
      }),
      talk("Thanks, that's all."),
    ],
  },
  {
    name: "Call 12",
    ...LOOKUP_STACK,
    requests: LOOSE_ASKS.map(lookup),
  },
  {
    name: "Call 13",
    ...LOOKUP_STACK,
    requests: HANDLE_ASKS.map(lookup),
  },
];

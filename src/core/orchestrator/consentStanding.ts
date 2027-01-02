import {
  type AllowanceOffer,
  allowanceCovers,
  type CaptainAllowance,
} from "@shared/captainAllowances";
import type { Card, PastCard } from "@shared/cards";
import { PUT_OFF_BY_REPLY_ACTION_ID } from "@shared/endedCard";
import type { ValidationAllowance, ValidationPermission } from "@shared/liveValidation";
import { cutText } from "@shared/textCut";
import type { CardStore } from "../storage/cardStore";
import type { TaskRecord } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";
import { escapeCardText } from "./cardText";
import {
  approvalStillActs,
  requestStillAsks,
  type ShownDecision,
  stackAsks,
} from "./validationQuestion";

/**
 * Where a consent a task asks the captain for stands, the one owner these
 * ask (docs/delivery-rigor.md, "Where a consent card stands"): the task
 * read, its card and its card's words, the card read, the emit's answer, the
 * message a new conversation opens with, and the record beside every
 * hand-off and first mate line. A consent is a card's marked yes or a
 * recorded live validation request, on a card or not asked on one yet. It is
 * worked out from typed facts each time - the yes the card offers, the
 * request's own state, the yes the app keeps and how the card ended - so in
 * them a card saved before this reads the same as one shown today. Any other
 * read that quotes a card gives its saved words.
 */

export type ConsentState =
  /** Up, or never closed: the captain has not answered. */
  | "waiting"
  /** The captain's own click, whose yes the app still keeps. */
  | "yes"
  | "declined"
  /** The captain pressed the yes, but the app keeps none from that press. */
  | "not-kept"
  | "put-off"
  /** Closed with no answer from the captain. */
  | "withdrawn"
  /** A kept yes the captain took back. */
  | "taken-back"
  /** A recorded request no card has asked the captain yet. */
  | "unasked"
  /** The captain's yes to a request whose facts changed or ended since. */
  | "lapsed"
  /** One card's asks ended differently; the words say how each stands. */
  | "mixed";

/** Who gave the card its state. */
export type ConsentBy = "captain" | "crewmate" | "first mate" | "app" | "nobody yet" | "unknown";

/** One consent's standing: a card's, or by its id that of a request on no card. */
export type ConsentStanding = {
  card?: string;
  request?: string;
  state: ConsentState;
  by: ConsentBy;
  words: string;
};

/** A consent with no answer of the captain's: what it asks for and where. */
export type OpenConsent = { asks: string; where: string };

/** What the record holds about one consent card, each fact typed. */
export type ConsentFacts = {
  offer: AllowanceOffer;
  /** The marked button's own words. */
  label: string;
  /** The yes the app keeps from this card now, whichever version of it was answered. */
  kept?: CaptainAllowance | undefined;
  /** When the version the offer rides went up; unknown on a card saved without it. */
  offeredAt?: number | undefined;
  /** How the card closed; undefined while it is open. */
  ending?: PastCard["ending"] | undefined;
  /** It closed because the captain put it off. */
  putOff?: boolean | undefined;
  /** The captain took back a yes given on this version. */
  takenBack?: boolean | undefined;
};

// i18n-exempt: served to the model, never shown.
const ENDED_BY: Record<NonNullable<PastCard["ending"]["by"]>, ConsentBy> = {
  captain: "captain",
  firstmate: "first mate",
  crewmate: "crewmate",
  // The card's own page runs its author's script.
  frame: "crewmate",
  host: "app",
};

// i18n-exempt: served to the model, never shown.
const WITHDRAWN_BY: Record<ConsentBy, string> = {
  captain: "The captain closed this card without choosing anything on it",
  crewmate: "This card's own crewmate closed it before the captain answered",
  "first mate": "The first mate closed this card before the captain answered it",
  app: "The app closed this card before the captain answered it",
  "nobody yet": "This card closed with no answer from the captain on the record",
  unknown: "This card closed with no answer from the captain on the record",
};

function stateOf(facts: ConsentFacts): { state: OneState; by: ConsentBy } {
  const { offer, kept, ending } = facts;
  // i18n-exempt: served to the model, never shown.
  if (!ending) return { state: "waiting", by: "nobody yet" };
  if (facts.putOff) return { state: "put-off", by: "captain" };
  // A choice saved without its closing observation names nobody, and only
  // the captain's was ever saved so (`CardStore.pastForAgent`).
  const chose = ending.how === "chose";
  const by = ending.by ? ENDED_BY[ending.by] : chose ? "captain" : "unknown";
  if (!chose || by !== "captain") return { state: "withdrawn", by };
  if (ending.actionId !== offer.action) return { state: "declined", by };
  if (kept && answersThisVersion(facts, kept)) return { state: "yes", by };
  if (facts.takenBack) return { state: "taken-back", by };
  // A button that sends answers says no through them (`answersSayYes`).
  return { state: offer.when?.length ? "declined" : "not-kept", by };
}

/** Whether the kept yes is this version's: a card shown again under its id leaves the earlier yes standing. */
function answersThisVersion({ offer, offeredAt }: ConsentFacts, kept: CaptainAllowance): boolean {
  return (
    !kept.checks &&
    kept.covers === offer.covers &&
    kept.gate === offer.gate &&
    (offeredAt === undefined || kept.at >= offeredAt)
  );
}

/** The state of one ask, which only a card of several can mix. */
type OneState = Exclude<ConsentState, "mixed">;

/** What each state's words are filled with, whichever kind of consent it is. */
type Filled = {
  by: ConsentBy;
  button: string;
  /** How the click on the button must go for it to be a yes, when the button alone is not one. */
  how: string;
  nothing: string;
  asked: string;
  kept: string;
  chose: string;
};

// i18n-exempt: served to the model, never shown.
const STATE_WORDS: Record<OneState, (filled: Filled) => string> = {
  waiting: ({ nothing, button, how, asked }) =>
    `This card still waits for the captain: nobody has answered it, so ${nothing} yet. Only the captain's own click on ${button}${how} gives this yes. ${asked}`,
  yes: ({ kept }) => `The captain said yes on this card, and the app keeps that yes: ${kept}`,
  declined: ({ chose, nothing, asked }) =>
    `The captain turned this card's yes down: they chose ${chose}, so ${nothing}. ${asked}`,
  "not-kept": ({ button, nothing, asked }) =>
    `The captain chose ${button}, but the app keeps no yes from that click, so ${nothing}. ${asked}`,
  "put-off": ({ nothing, asked }) =>
    `The captain put this card off without answering it, so ${nothing}. ${asked}`,
  "taken-back": ({ nothing, asked }) =>
    `The captain said yes on this card and later took that yes back, so ${nothing} now: ask again before anything it covered. ${asked}`,
  withdrawn: ({ by, nothing, asked }) => `${WITHDRAWN_BY[by]}, so ${nothing}. ${asked}`,
  unasked: ({ nothing, asked }) =>
    `No card has asked the captain this yet: nobody has answered it, so ${nothing} yet. ${asked}`,
  lapsed: ({ nothing, asked }) =>
    `The captain said yes on this card, but what that yes covered has changed or ended since, so ${nothing} now: ask again. ${asked}`,
};

// i18n-exempt: served to the model, never shown.
const MIXED = "This card asks more than one thing, and each stands on its own.";

/**
 * The state, who gave it and the words these reads serve for it. `mark` goes
 * around the card author's own words, for a card an unsafe data reader wrote.
 */
export function consentStanding(
  facts: ConsentFacts,
  mark: (words: string) => string = (words) => words,
): ConsentStanding {
  const { offer, kept } = facts;
  const { state, by } = stateOf(facts);
  const button = `"${mark(facts.label)}"`;
  const other = kept && state !== "yes" ? kept : undefined;
  const keptWords = (entry: CaptainAllowance) =>
    `"${mark(entry.words)}". ${allowanceCovers({ ...entry, covers: mark(entry.covers) })}`;
  // i18n-exempt: served to the model, never shown.
  const still = other
    ? ` An earlier yes on this card still stands, for what it covered then: ${keptWords(other)}`
    : "";
  // i18n-exempt: served to the model, never shown.
  const words = STATE_WORDS[state]({
    by,
    button,
    how: offer.when?.length ? ", with an answer the card names as the yes," : "",
    // A yes given on another version stays on the task's list, so only this one allows nothing.
    nothing: other ? "this version of it allows nothing" : "it allows nothing",
    asked: `What it ${state === "waiting" ? "asks" : "asked"} for, as the card says it: "${mark(offer.covers)}".`,
    kept: kept ? keptWords(kept) : "",
    chose:
      facts.ending?.actionId === offer.action
        ? `${button} with no answer the card names as the yes`
        : `"${mark(facts.ending?.label ?? facts.ending?.actionId ?? "")}" and not ${button}`,
  });
  return { card: offer.card, state, by, words: `${words}${still}` };
}

/** How the card a request was asked on stands now, each fact typed. */
type RequestCard = {
  /** It is up and asks the request: with the offer it was bound to (`stackAsks`), or again after a put-off (`cameBack`). */
  asks: boolean;
  /** How it closed; undefined while it is up, and when the captain closed a version that no longer asked the request. */
  ending?: PastCard["ending"] | undefined;
  /** It closed because the captain put it off while it still asked the request. */
  putOff: boolean;
  /** The answer on the request is a choice that puts the card off, which says no to nothing. */
  setAside: boolean;
  /** The captain's own choice that closed it while it still asked the request, when that was no put-off. */
  chose?: { yes: boolean; label: string } | undefined;
  /** Who wrote the card, and so who took the question off one still up. */
  author: ConsentBy;
};

/** Where one request stands; `chose` is the button that turned it down, when its own record holds another. */
type RequestStands = { state: OneState; by: ConsentBy; chose?: string };

/** Where a request with no answer on its record stands, from the card it was asked on. */
function unansweredState(card: RequestCard | undefined): RequestStands {
  if (!card || card.asks)
    // i18n-exempt: served to the model, never shown.
    return { state: card ? "waiting" : "unasked", by: "nobody yet" };
  if (card.putOff) return { state: "put-off", by: "captain" };
  if (card.chose)
    return card.chose.yes
      ? { state: "not-kept", by: "captain" }
      : { state: "declined", by: "captain", chose: card.chose.label };
  if (!card.ending) return { state: "withdrawn", by: card.author };
  return { state: "withdrawn", by: card.ending.by ? ENDED_BY[card.ending.by] : "unknown" };
}

/**
 * Where one recorded request stands, from its own state and, while that holds
 * no answer to it, the card it was asked on. `kept` says whether the yes an
 * approved check rests on is still on the task's list, and `acts` whether an
 * approved effect could still start on its yes (`approvalStillActs`).
 */
export function requestState(
  permission: Pick<ValidationPermission, "state" | "answer" | "request">,
  card: RequestCard | undefined,
  { kept, acts }: { kept: boolean; acts: boolean },
): RequestStands {
  switch (permission.state) {
    case "requested":
      return unansweredState(card);
    case "declined":
      // A button that puts the card off records its request declined, yet says no to nothing.
      return card?.setAside ? unansweredState(card) : { state: "declined", by: "captain" };
    case "expired":
      return permission.answer
        ? { state: "lapsed", by: "captain" }
        : { state: "withdrawn", by: "app" };
    case "approved":
      if (!acts) return { state: "lapsed", by: "captain" };
      return {
        state: permission.request.kind !== "check" || kept ? "yes" : "taken-back",
        by: "captain",
      };
    case "started":
    case "succeeded":
    case "failed":
    case "unknown":
      return { state: "yes", by: "captain" };
  }
}

/** The longest a request's own words run in these lines. */
const ASK_WORDS = 300;

/** What a request asks for, in its author's words and the app's word for its kind. */
function requestAsks({ request, scenario }: ValidationPermission, mark = (words: string) => words) {
  const text = request.kind === "effect" ? request.action : scenario.action;
  const said = `"${mark(text.length > ASK_WORDS ? `${cutText(text, ASK_WORDS - 1)}…` : text)}"`;
  // i18n-exempt: served to the model, never shown.
  if (request.kind === "gap") return `going ahead without live proof of ${said}`;
  // i18n-exempt: served to the model, never shown.
  return request.kind === "check" ? `running the check ${said}` : said;
}

/** What the captain's yes to a request covers, and what its record says came of it. */
function requestYes(
  permission: ValidationPermission,
  mark: (words: string) => string = (words) => words,
): string {
  const { request, scenario, state } = permission;
  // i18n-exempt: served to the model, never shown.
  if (request.kind === "gap") return `${requestAsks(permission, mark)}; it records no live pass`;
  // i18n-exempt: served to the model, never shown.
  if (request.kind === "check")
    return `${requestAsks(permission, mark)}, while each run uses only "${mark(scenario.resources ?? "")}" and costs no more than "${mark(scenario.cost ?? "")}"`;
  // i18n-exempt: served to the model, never shown.
  return `${requestAsks(permission, mark)}, that exact action and no other${state === "approved" ? "" : `; the record says it ${state === "unknown" ? "started and its outcome is unknown" : state}`}`;
}

/** The words for a card's requests that stand alike. */
function requestsWords(
  { state, by, chose }: RequestStands,
  alike: readonly ValidationPermission[],
  label: string,
  listed: boolean,
  mark: (words: string) => string = (words) => words,
): string {
  const button = `"${mark(label)}"`;
  const answer = alike[0]?.answer;
  const approval = alike[0]?.decision?.action;
  // i18n-exempt: served to the model, never shown.
  return STATE_WORDS[state]({
    by,
    button,
    how: listed ? ", for each row they leave ticked," : "",
    nothing: "it allows nothing",
    asked: `What it ${state === "waiting" || state === "unasked" ? "asks" : "asked"} for: ${alike.map((one) => requestAsks(one, mark)).join("; ")}.`,
    kept: `"${mark(answer?.label ?? "")}", for ${alike.map((one) => requestYes(one, mark)).join("; ")}.`,
    chose:
      chose === undefined && answer?.action === approval
        ? `${button} without ticking this`
        : `"${mark(chose ?? answer?.label ?? "")}" and not ${button}`,
  });
}

/** One card's standings as the one these reads serve: alike, its state; otherwise `mixed`, each in its own words. */
function cardStanding(
  card: string,
  parts: readonly ConsentStanding[],
): ConsentStanding | undefined {
  const [first, ...rest] = parts;
  if (!first || rest.length === 0) return first;
  const alike = rest.every((part) => part.state === first.state && part.by === first.by);
  const by = rest.every((part) => part.by === first.by) ? first.by : "unknown";
  const words = parts.map((part) => part.words).join(" ");
  return alike
    ? { card, state: first.state, by, words }
    : { card, state: "mixed", by, words: `${MIXED} ${words}` };
}

/**
 * The record of a task's unanswered consents, as it stands beside a hand-off
 * or a first mate line: the agent's own words stay as they were sent, and
 * this says nothing of them (outside request #4042).
 */
export function openConsentWords(open: readonly OpenConsent[]): string | undefined {
  if (open.length === 0) return undefined;
  const one = open.length === 1;
  // i18n-exempt: served to the model, never shown.
  return [
    `On the record: ${one ? "this question waits" : `these ${open.length} questions wait`} for the captain. Nobody has answered ${one ? "it" : "any of them"}.`,
    ...open.map(({ asks, where }) => `- ${asks} (${where})`),
    `${one ? "It allows" : "Each allows"} nothing until the app records the captain's own yes to it.`,
  ].join("\n");
}

/** The host's own drawing of a card's marked yes (`allowsStrip`), as every saved body holds it: its fills are escaped, so none closes it early. */
const ALLOWS_STRIP = /<section class="inf-call" data-inf-call="allows">[\s\S]*?<\/section>/g;

/**
 * A consent card's body as an agent reads it: the strip drawn for the person,
 * which says what a click would allow, gives way to where the card stands
 * now. A stopped call's strip shows the exact call and stays beside it.
 */
export function bodyWithStanding(body: string, standing: ConsentStanding): string {
  const now = `<section class="inf-call" data-inf-consent="${standing.state}"><p>${escapeCardText(standing.words)}</p></section>`;
  const served = body.replace(ALLOWS_STRIP, () => now);
  return served === body ? `${body}${now}` : served;
}

type ConsentCard = Pick<Card, "id" | "taskId" | "author">;

export type ConsentHost = {
  tasks: Pick<TaskService, "get" | "eventsOfKindBetween">;
  cardStore: Pick<CardStore, "get" | "past" | "lastEmittedOfferAt" | "observations" | "offer">;
  /** The card as the captain's stack holds it; undefined once it closed. */
  openCard(cardId: string): Card | undefined;
  /** The author's own words inside a line, marked when an unsafe data reader wrote them. */
  mark(card: ConsentCard, words: string): string;
  /** Every yes the task's requests may rest on now (`keptYeses`). */
  yeses(record: TaskRecord): readonly ValidationAllowance[];
};

/** Whether this choice on a card puts it off: a Not until button, or its author's reply on the captain's words. */
function putsOff(actions: Card["actions"], chosen: string | undefined): boolean {
  return (
    chosen === PUT_OFF_BY_REPLY_ACTION_ID ||
    actions.some((action) => action.id === chosen && action.until !== undefined)
  );
}

/** The version the record last read the task's work at, which its requests are held against. */
function recordedHead(record: TaskRecord | undefined): string {
  return record?.delivery?.validationHead ?? record?.delivery?.headSha ?? "";
}

/** Where an unanswered consent is, for the line that names it. */
function placeWords(state: ConsentState, card: string | undefined): string {
  // i18n-exempt: served to the model, never shown.
  if (!card || state === "unasked") return "on no card yet";
  // i18n-exempt: served to the model, never shown.
  if (state === "put-off") return `card ${card}, which they put off`;
  // i18n-exempt: served to the model, never shown.
  return state === "waiting" ? `card ${card}` : `card ${card} no longer asks it`;
}

/** Reads each consent's facts off the record for every surface that serves one. */
export class ConsentCards {
  constructor(private readonly host: ConsentHost) {}

  /** Where this card stands, or undefined when it asks for no yes the app records. */
  of(card: ConsentCard): ConsentStanding | undefined {
    return this.standing(card, (words) => this.host.mark(card, words));
  }

  /**
   * Every consent of a task: its marked cards in the order each last went up,
   * its validation cards, then each request still to be asked on a card.
   */
  forTask(taskId: string): ConsentStanding[] {
    const record = this.host.tasks.get(taskId);
    if (!record) return [];
    const permissions = this.permissions(record);
    const cards = new Set([
      ...this.offers(taskId).map((offer) => offer.card),
      ...permissions.flatMap(({ decision }) => (decision ? [decision.card] : [])),
    ]);
    return [
      ...[...cards].flatMap((id) => {
        const card = this.saved(id);
        const standing = card && this.of(card);
        return standing ? [standing] : [];
      }),
      ...permissions
        .filter((one) => one.state === "requested" && !one.decision && this.stillAsks(record, one))
        .map((one): ConsentStanding => {
          const stands = requestState(one, undefined, this.yesOf(record, one));
          return {
            request: one.request.id,
            ...stands,
            words: requestsWords(stands, [one], "", false, this.marks(record)),
          };
        }),
    ];
  }

  /**
   * Each consent of a task the captain has not answered: one a card asks, a
   * marked yes they put off, and a request that would still act if they said
   * yes, put off, its card closed or none put up. A yes that already covers
   * a request no card asks leaves it out.
   */
  openFor(taskId: string): OpenConsent[] {
    const record = this.host.tasks.get(taskId);
    if (!record) return [];
    const marked = this.offers(taskId).flatMap((offer): OpenConsent[] => {
      const card = this.saved(offer.card);
      const facts = card && this.facts(card);
      const state = facts && stateOf(facts).state;
      if (!card || (state !== "waiting" && state !== "put-off")) return [];
      const covers = cutText(offer.covers, ASK_WORDS);
      return [{ asks: `"${this.host.mark(card, covers)}"`, where: placeWords(state, card.id) }];
    });
    const requested = this.permissions(record).flatMap((one): OpenConsent[] => {
      if (one.state !== "requested" && one.state !== "declined") return [];
      const { state } = requestState(one, this.requestCard(one), this.yesOf(record, one));
      if (state === "declined" || state === "not-kept") return [];
      // A put-off by a button is recorded as declined, yet it asks as any unanswered request does.
      if (state !== "waiting" && !this.stillAsks(record, { ...one, state: "requested" })) return [];
      // i18n-exempt: served to the model, never shown.
      const where = `request ${one.request.id}, ${placeWords(state, one.decision?.card)}`;
      return [{ asks: requestAsks(one, this.marks(record)), where }];
    });
    return [...marked, ...requested];
  }

  /** A saved body of the card with its standing in place of the strip drawn for the person; any other card's body as saved. */
  body(card: ConsentCard & Pick<Card, "body">): string {
    const standing = this.standing(card);
    return standing ? bodyWithStanding(card.body, standing) : card.body;
  }

  private standing(
    card: ConsentCard,
    mark?: (words: string) => string,
  ): ConsentStanding | undefined {
    const facts = this.facts(card);
    return cardStanding(card.id, [
      ...(facts ? [consentStanding(facts, mark)] : []),
      ...this.requestStandings(card, mark),
    ]);
  }

  /** Where the requests this card last asked stand, those that stand alike together. */
  private requestStandings(
    { id, taskId }: ConsentCard,
    mark?: (words: string) => string,
  ): ConsentStanding[] {
    const record = taskId ? this.host.tasks.get(taskId) : undefined;
    const bound = record
      ? this.permissions(record).filter(({ decision }) => decision?.card === id)
      : [];
    if (bound.length === 0) return [];
    const open = this.host.openCard(id);
    const saved = this.saved(id);
    const shown = bound.some(({ decision }) => decision?.offer === saved?.offerId)
      ? saved?.offerId
      : bound.at(-1)?.decision?.offer;
    const asked = bound.filter(({ decision }) => decision?.offer === shown);
    const action = asked[0]?.decision?.action;
    const actions =
      (open ? undefined : this.host.cardStore.past(id)?.actions) ?? saved?.actions ?? [];
    const label = actions.find((one) => one.id === action)?.label ?? action ?? "";
    const groups = new Map<
      string,
      { stands: ReturnType<typeof requestState>; alike: ValidationPermission[] }
    >();
    for (const one of asked) {
      const stands = requestState(one, this.requestCard(one), this.yesOf(record, one));
      const key = `${stands.state} ${stands.by}`;
      const group = groups.get(key) ?? { stands, alike: [] };
      group.alike.push(one);
      groups.set(key, group);
    }
    const earlier = bound.filter(
      (one) =>
        !asked.includes(one) &&
        requestState(one, undefined, this.yesOf(record, one)).state === "yes",
    );
    // i18n-exempt: served to the model, never shown.
    const still = earlier.length
      ? ` An earlier yes on this card still stands, for what it covered then: ${earlier.map((one) => requestYes(one, mark)).join("; ")}.`
      : "";
    return [...groups.values()].map(({ stands, alike }, at, all) => ({
      card: id,
      state: stands.state,
      by: stands.by,
      words: `${requestsWords(stands, alike, label, asked.length > 1, mark)}${at === all.length - 1 ? still : ""}`,
    }));
  }

  /**
   * What is left of the yes an approval rests on: whether it is still on the
   * task's list, where one saved with none named rests on its own, and
   * whether it still lets the request act.
   */
  private yesOf(
    record: TaskRecord | undefined,
    permission: ValidationPermission,
  ): { kept: boolean; acts: boolean } {
    const { yes } = permission;
    const delivery = record?.delivery;
    const state = delivery?.liveValidation;
    return {
      kept:
        yes === undefined ||
        delivery?.captainAllowances?.some((entry) => entry.card === yes) === true,
      acts: state !== undefined && approvalStillActs(state, permission, recordedHead(record)),
    };
  }

  /** How the card a request was asked on stands now; undefined when none asked it. */
  private requestCard({ decision, answer }: ValidationPermission): RequestCard | undefined {
    if (!decision) return undefined;
    const { card } = decision;
    const open = this.host.openCard(card);
    const past = open ? undefined : this.host.cardStore.past(card);
    // Its author may have taken the buttons off since, so the version it was asked on says what the answer chose.
    const asked = answer && this.host.cardStore.offer(card, decision.offer)?.payload.actions;
    const putOff = past !== undefined && putsOff(past.actions, past.ending.actionId);
    // What the captain did with a version that left this request out is no answer to it:
    // its author took it off the card before then.
    const last = this.saved(card);
    const ending =
      past &&
      ((past.ending.by !== "captain" && !putOff) ||
        (last !== undefined && this.showsAsAsked(decision, last)))
        ? past.ending
        : undefined;
    const chose = !putOff && ending?.how === "chose" && ending.by === "captain";
    return {
      asks:
        stackAsks({ get: (id) => this.host.openCard(id) })(decision) ||
        (open !== undefined && this.cameBack(decision, open)),
      ending,
      putOff: putOff && ending !== undefined,
      setAside: putsOff(asked ?? (past ?? open)?.actions ?? [], answer?.action),
      ...(chose
        ? {
            chose: {
              yes: ending.actionId === decision.action,
              label: ending.label ?? ending.actionId ?? "",
            },
          }
        : {}),
      // i18n-exempt: served to the model, never shown.
      author: this.saved(card)?.author === "firstmate" ? "first mate" : "crewmate",
    };
  }

  /** Whether this version of a card still asks a request as it was asked: the offer it was bound to, or one that reads the same. */
  private showsAsAsked({ card, offer, action }: ShownDecision, version: Card): boolean {
    if (!version.actions.some((item) => item.id === action)) return false;
    if (version.offerId === offer) return true;
    const asked = this.host.cardStore.offer(card, offer)?.payload;
    return asked?.title === version.title && asked.body === version.body;
  }

  /**
   * Whether the card a request was asked on is up again as it was asked,
   * after the captain put it off: the app raises the same card under a new
   * offer (`PutOffs`), which the request is not bound to.
   */
  private cameBack(decision: ShownDecision, up: Card): boolean {
    if (!this.showsAsAsked(decision, up)) return false;
    const seen = this.host.cardStore.observations(decision.card);
    const asked = seen.find((entry) => entry.kind === "offer" && entry.id === decision.offer);
    return (
      asked?.kind === "offer" &&
      seen.some(
        (entry) =>
          entry.kind === "action" &&
          entry.lifecycleId === asked.lifecycleId &&
          entry.payload.closes &&
          putsOff(asked.payload.actions, entry.payload.actionId),
      )
    );
  }

  private stillAsks(record: TaskRecord, permission: ValidationPermission): boolean {
    const state = record.delivery?.liveValidation;
    return (
      state !== undefined &&
      requestStillAsks(state, permission, recordedHead(record), this.host.yeses(record))
    );
  }

  /** The words a task's own crewmate wrote, marked as its cards' are. */
  private marks(record: TaskRecord): (words: string) => string {
    return (words) =>
      this.host.mark({ id: record.id, taskId: record.id, author: "crewmate" }, words);
  }

  private saved(cardId: string): Card | undefined {
    return this.host.openCard(cardId) ?? this.host.cardStore.get(cardId);
  }

  private offers(taskId: string): readonly AllowanceOffer[] {
    return this.host.tasks.get(taskId)?.delivery?.allowanceOffers ?? [];
  }

  private permissions(record: TaskRecord): readonly ValidationPermission[] {
    return record.delivery?.liveValidation?.permissions ?? [];
  }

  private facts({ id, taskId }: ConsentCard): ConsentFacts | undefined {
    const offer = taskId && this.offers(taskId).find((entry) => entry.card === id);
    if (!taskId || !offer) return undefined;
    const past = this.host.openCard(id) ? undefined : this.host.cardStore.past(id);
    const card = this.saved(id);
    const lifecycle = card?.lifecycleId;
    const offeredAt = lifecycle ? this.host.cardStore.lastEmittedOfferAt(id, lifecycle) : undefined;
    const actions = past?.actions ?? card?.actions ?? [];
    const chosen = past?.ending.actionId;
    return {
      offer,
      label: actions.find((action) => action.id === offer.action)?.label ?? offer.action,
      kept: this.host.tasks
        .get(taskId)
        ?.delivery?.captainAllowances?.find((entry) => entry.card === id),
      offeredAt,
      ending: past?.ending,
      putOff: past !== undefined && putsOff(past.actions, past.ending.actionId),
      takenBack: chosen === offer.action && this.takenBack(taskId, id, offeredAt),
    };
  }

  /**
   * Whether a yes given since `since` was taken back, by the row
   * `withdrawAllowance` leaves, since the kept yes itself is gone. One given
   * on an earlier version can be taken back after this one was answered.
   */
  private takenBack(taskId: string, cardId: string, since = 0): boolean {
    return this.host.tasks
      .eventsOfKindBetween(taskId, "note", since, Number.MAX_SAFE_INTEGER)
      .some((event) => {
        const taken = event.data?.allowanceWithdrawn as CaptainAllowance | undefined;
        return taken?.card === cardId && taken.at >= since;
      });
  }
}

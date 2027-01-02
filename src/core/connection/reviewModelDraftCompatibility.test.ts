import { ALLOW_MENU } from "@shared/allowMenu";
import { BUILD_MENU } from "@shared/buildMenu";
import {
  BROUGHT_OVER_PICKS,
  CARD_DRAFTS,
  type CardDraft,
  cardDraftSchema,
  ENDED_CARD_DRAFTS,
} from "@shared/cardDrafts";
import { FILES_WAITING, type WaitingElsewhere } from "@shared/filesWaiting";
import { REVIEW_MODEL_MENU } from "@shared/reviewModels";
import { expect, it } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { changed, home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

// The review button's model pick in a card's draft (`review-model-menu.md`):
// a window from before the change reads a draft strictly, so it gets every
// draft - read, answered or pushed live - without the pick, and a window
// listing the change gets it whole.

/** A draft as a window from before the change reads it. */
const olderDraft = cardDraftSchema.omit({
  reviewModel: true,
  unsentPicks: true,
  broughtOver: true,
  waiting: true,
});

const draft: CardDraft = {
  cardId: "card-1",
  revision: 2,
  answers: [{ name: "harbour", values: ["south"], labels: ["South Basin"], changed: true }],
  words: "",
  notes: [],
  reviewModel: {
    actionId: "critique",
    pick: { model: "xai/grok-5-heavy" },
    name: "Grok 5 Heavy",
    level: "high",
  },
};
const { reviewModel: _pick, ...withoutPick } = draft;

it("sends a window from before the change each draft without the review model pick, and a current window the pick", async () => {
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:cards:drafts") return [draft];
      if (channel === "inf:cards:draft") return { draft, passed: { reviewModel: true } };
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const older = await connectClient(await at.join(), { changes: [CARD_DRAFTS] });
  const current = await connectClient(await at.join(), {
    changes: [CARD_DRAFTS, REVIEW_MODEL_MENU],
  });
  const first = await connectClient(await at.join());
  changed(at.events);
  await first.push(() => true);
  const cursor = first.cursor();

  const read = await older.invoke("inf:cards:drafts", []);
  expect(read).toEqual([withoutPick]);
  expect(olderDraft.array().safeParse(read).success).toBe(true);
  expect(await current.invoke("inf:cards:drafts", [])).toEqual([draft]);

  const change = { since: 1, reviewModel: draft.reviewModel ?? null };
  expect(await older.invoke("inf:cards:draft", ["card-1", change])).toEqual({
    draft: withoutPick,
    passed: {},
  });
  expect(await current.invoke("inf:cards:draft", ["card-1", change])).toEqual({
    draft,
    passed: { reviewModel: true },
  });

  at.events.emit("inf:cards:draft", draft);
  changed(at.events);
  for (const view of [older, current]) await view.push((push) => push.seq === cursor.seq + 1);
  expect(older.lives).toEqual([{ channel: "inf:cards:draft", payload: withoutPick }]);
  expect(current.lives).toEqual([{ channel: "inf:cards:draft", payload: draft }]);
});

// `ended-card-drafts.md`: a window from before that change reads a draft strictly too, so it gets
// an ended card's draft without the count, whichever of the two changes it lists.
it("sends the count of picks not sent only to a window listing its change", async () => {
  const ended: CardDraft = { ...withoutPick, unsentPicks: 1 };
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:cards:drafts") return [ended];
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const older = await connectClient(await at.join(), { changes: [CARD_DRAFTS, REVIEW_MODEL_MENU] });
  const current = await connectClient(await at.join(), {
    changes: [CARD_DRAFTS, ENDED_CARD_DRAFTS],
  });
  expect(await older.invoke("inf:cards:drafts", [])).toEqual([withoutPick]);
  expect(await current.invoke("inf:cards:drafts", [])).toEqual([ended]);
});

// `brought-over-picks.md`: a window from before that change reads a draft strictly too, so it gets a
// new card's draft with its picks but without which of them were brought over.
it("says which picks were brought over only to a window listing its change", async () => {
  const given: CardDraft = { ...withoutPick, broughtOver: ["harbour"] };
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:cards:drafts") return [given];
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const older = await connectClient(await at.join(), {
    changes: [CARD_DRAFTS, REVIEW_MODEL_MENU, ENDED_CARD_DRAFTS],
  });
  const current = await connectClient(await at.join(), {
    changes: [CARD_DRAFTS, BROUGHT_OVER_PICKS],
  });
  expect(await older.invoke("inf:cards:drafts", [])).toEqual([withoutPick]);
  expect(await current.invoke("inf:cards:drafts", [])).toEqual([given]);
});

// The yes picked on a card's Allow menu (`allow-menu.md`), a part added later:
// a window that reads the review pick and not this one keeps the pick it reads.
it("sends a window that reads the review pick but not the Allow menu's each draft without that yes", async () => {
  const both: CardDraft = { ...draft, allow: "task" };
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:cards:drafts") return [both];
      if (channel === "inf:cards:draft") return { draft: both, passed: { allow: true } };
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const older = await connectClient(await at.join(), {
    changes: [CARD_DRAFTS, REVIEW_MODEL_MENU],
  });
  const current = await connectClient(await at.join(), {
    changes: [CARD_DRAFTS, REVIEW_MODEL_MENU, ALLOW_MENU],
  });

  expect(await older.invoke("inf:cards:drafts", [])).toEqual([draft]);
  expect(await current.invoke("inf:cards:drafts", [])).toEqual([both]);

  const change = { since: 1, allow: "task" as const };
  expect(await older.invoke("inf:cards:draft", ["card-1", change])).toEqual({ draft, passed: {} });
  expect(await current.invoke("inf:cards:draft", ["card-1", change])).toEqual({
    draft: both,
    passed: { allow: true },
  });
});

// The settings picked on a plan's approval (`build-menu.md`), a part added later still.
it("sends a window that reads the Allow menu's yes but not a plan's settings each draft without those settings", async () => {
  const both: CardDraft = {
    ...draft,
    buildSettings: { actionId: "build", settings: { priority: "urgent", merging: "asks" } },
  };
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:cards:drafts") return [both];
      if (channel === "inf:cards:draft") return { draft: both, passed: { buildSettings: true } };
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const changes = [CARD_DRAFTS, REVIEW_MODEL_MENU, ALLOW_MENU];
  const older = await connectClient(await at.join(), { changes });
  const current = await connectClient(await at.join(), { changes: [...changes, BUILD_MENU] });

  expect(await older.invoke("inf:cards:drafts", [])).toEqual([draft]);
  expect(await current.invoke("inf:cards:drafts", [])).toEqual([both]);

  const change = { since: 1, buildSettings: both.buildSettings ?? null };
  expect(await older.invoke("inf:cards:draft", ["card-1", change])).toEqual({ draft, passed: {} });
  expect(await current.invoke("inf:cards:draft", ["card-1", change])).toEqual({
    draft: both,
    passed: { buildSettings: true },
  });
});

// `files-waiting-elsewhere.md`, a rule for every case: a client that does not list the change never
// gets what waits, and none of a draft that says nothing else. Every client, draft and answer.
it("says what waits on another page only to a client listing its change, in every answer and live frame", async () => {
  const one: WaitingElsewhere = {
    page: "page-1",
    device: "device-1",
    name: "MacBook Pro",
    pictures: 1,
    files: 0,
  };
  const empty = { cardId: "card-1", revision: 0, answers: [], words: "", notes: [] };
  let now: CardDraft = empty;
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:cards:drafts") return [now];
      if (channel === "inf:cards:draft") return { draft: now, passed: {} };
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const older = await connectClient(await at.join(), { changes: [CARD_DRAFTS] });
  const current = await connectClient(await at.join(), { changes: [CARD_DRAFTS, FILES_WAITING] });
  const first = await connectClient(await at.join());
  const heard = { older: [] as unknown[], current: [] as unknown[] };
  for (const held of [empty, withoutPick])
    for (const waiting of [undefined, [], [one]] as const) {
      now = { ...held, ...(waiting ? { waiting: [...waiting] } : {}) };
      const says = held.revision > 0 || waiting === undefined;
      expect(await older.invoke("inf:cards:drafts", [])).toEqual(says ? [held] : []);
      expect(await current.invoke("inf:cards:drafts", [])).toEqual([now]);
      const change = { since: 0, words: held.words };
      expect(await older.invoke("inf:cards:draft", ["card-1", change])).toEqual({
        draft: held,
        passed: {},
      });
      at.events.emit("inf:cards:draft", now);
      if (says) heard.older.push(held);
      heard.current.push(now);
    }
  changed(at.events);
  await first.push(() => true);
  const cursor = first.cursor();
  for (const view of [older, current]) await view.push((push) => push.seq === cursor.seq);
  expect(older.lives.map(({ payload }) => payload)).toEqual(heard.older);
  expect(current.lives.map(({ payload }) => payload)).toEqual(heard.current);
});

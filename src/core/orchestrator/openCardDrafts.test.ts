import type { Card } from "@shared/cards";
import { expect, it } from "vitest";
import type { BrowserViewer } from "../browser/browserViews";
import { CardStore } from "../storage/cardStore";
import { openInMemoryDatabase } from "../storage/db";
import { openCardDrafts } from "./openCardDrafts";

// docs/card-authoring.md, "Files that wait elsewhere": a browser's line stands
// across the first mate's restart, whose list of browsers is read a moment
// after the drafts open, and goes with a browser the list no longer names.

const CARD: Card = {
  id: "card-1",
  author: "firstmate",
  priority: 20,
  title: "Choose where the survey starts",
  meta: "firstmate",
  body: "<p>Pick a harbour.</p>",
  actions: [{ id: "go", label: "Start the survey" }],
  status: "ready",
  createdAt: 1,
};

it("keeps a paired browser's line while the browsers list is read, and takes a removed one's away", async () => {
  const db = openInMemoryDatabase();
  new CardStore(db).upsert(CARD);
  const names = new Map<string, string>();
  const open = (read: () => void) => {
    let readIn = () => {};
    const loaded = new Promise<void>((done) => {
      readIn = () => {
        read();
        done();
      };
    });
    const drafts = openCardDrafts(
      {
        db,
        ownName: () => "Studio",
        devices: {
          list: () => [],
          lastSeen: () => undefined,
          readable: () => true,
          subscribe: (listener) => {
            listener();
            return () => {};
          },
        },
        paired: {
          pairedBrowsers: {
            nameOf: (id) => names.get(id),
            loaded,
            subscribe: () => () => {},
          },
        },
      },
      () => {},
    );
    return { drafts, readIn };
  };
  const waiting = (drafts: ReturnType<typeof open>["drafts"]) =>
    drafts.of(CARD.id).waiting?.map(({ name, pictures }) => ({ name, pictures }));
  const shown = [{ name: "Safari", pictures: 1 }];

  const first = open(() => names.set("browser-1", "Safari"));
  first.readIn();
  const tab: BrowserViewer = {
    device: "browser-1",
    browser: "browser-1",
    show: () => {},
    onGone: () => {},
  };
  const page = { page: "tab-1", cards: [{ card: CARD.id, pictures: 1, files: 0 }] };
  first.drafts.waiting.hear(tab, [page]);
  expect(waiting(first.drafts)).toEqual(shown);

  names.clear();
  const second = open(() => names.set("browser-1", "Safari"));
  second.readIn();
  await Promise.resolve();
  expect(waiting(second.drafts)).toEqual(shown);

  names.clear();
  const third = open(() => {});
  third.readIn();
  await Promise.resolve();
  names.set("browser-1", "Safari");
  expect(waiting(third.drafts)).toBeUndefined();
});

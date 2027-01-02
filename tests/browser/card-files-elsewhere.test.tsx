import type { CardDraft } from "@shared/cardDrafts";
import type { Card } from "@shared/cards";
import type { WaitingElsewhere } from "@shared/filesWaiting";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { pastePictures, picturePng } from "./prompt";
import { bodyDrawn, inShown, shownEntry, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * Files that wait elsewhere (docs/card-authoring.md). An outside user saw a
 * picture attached to a card on one screen, not yet sent, missing on the same
 * card elsewhere with nothing there saying that one waits. The card's field
 * says how many wait and where: in reach, out of reach with the time, and in
 * another window on this computer; never about what this window holds itself,
 * whose counts alone it tells its program.
 */

const TITLE = "Choose where the survey starts";
const WITHOUT_ONE = " An answer from here goes without it.";
const WITHOUT_MORE = " An answer from here goes without them.";

test("a card says how many pictures and files wait on another screen, and where", async () => {
  const home = subscribed(await seededHome({ title: TITLE }));
  const card = (home["inf:cards:list"] as Card[]).find((shown) => shown.title === TITLE);
  if (!card) throw new Error("The seeded home shows no card");
  const bridge = fakeBridge(home);
  bridge.answer("inf:cards:seen-update", { ok: true });
  await openSize();
  await openWindow(bridge);
  await bodyDrawn(TITLE);
  await stageAtRest();

  const lines = () =>
    [...(shownEntry()?.querySelectorAll("[data-files-elsewhere]") ?? [])].map(
      // Browsers differ in the space before AM.
      (line) => line.textContent?.replaceAll("\u202f", " "),
    );
  const field = () => inShown(`[data-card-reply="${card.id}"] textarea`) as HTMLTextAreaElement;
  const say = (...waiting: WaitingElsewhere[]) => {
    const draft: CardDraft = {
      cardId: card.id,
      revision: 0,
      ...(card.lifecycleId ? { lifecycle: card.lifecycleId } : {}),
      answers: [],
      words: "",
      notes: [],
      waiting,
    };
    bridge.push("inf:cards:draft", draft);
  };
  const pro = { page: "page-pro", device: "device-pro", name: "MacBook Pro" };

  // Section: in reach, above the field, which keeps the words typed here.
  await userEvent.click(page.elementLocator(field()));
  await userEvent.keyboard("Mine");
  say({ ...pro, pictures: 1, files: 0 });
  await expect.poll(lines).toEqual([`1 picture waits on MacBook Pro.${WITHOUT_ONE}`]);
  const line = inShown("[data-files-elsewhere]") as HTMLElement;
  expect(line.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    field().getBoundingClientRect().top,
  );
  expect(field().value).toBe("Mine");

  // Section: out of reach, with the time on this reader's clock.
  const at = new Date();
  at.setHours(0, 5, 0, 0);
  say({ ...pro, pictures: 1, files: 0, heardAt: at.getTime() });
  await expect
    .poll(lines)
    .toEqual([
      `1 picture was waiting on MacBook Pro when it was last in reach, 12:05 AM.${WITHOUT_ONE}`,
    ]);

  // Section: another window on this computer, and one line for each device, the answer said once.
  say(
    { page: "page-here", device: null, name: "MacBook Air", pictures: 0, files: 1 },
    { ...pro, pictures: 2, files: 0 },
    { ...pro, page: "page-pro-2", pictures: 0, files: 1 },
  );
  await expect
    .poll(lines)
    .toEqual([
      "1 file waits in another window on this computer.",
      `2 pictures and 1 file wait on MacBook Pro.${WITHOUT_MORE}`,
    ]);

  // Section: sent or removed there, the lines go.
  say();
  await expect.poll(lines).toEqual([]);

  // Section: a picture here is told as a count alone, and this window says nothing of its own.
  expect(bridge.requests("inf:cards:waiting-here")).toEqual([]);
  pastePictures(field(), await picturePng(), [{ name: "receipt.png" }]);
  await expect.poll(() => bridge.requests("inf:cards:waiting-here").length).toBe(1);
  const told = bridge.requests("inf:cards:waiting-here")[0]?.[0];
  expect(told).toEqual({
    page: expect.any(String),
    cards: [{ card: card.id, pictures: 1, files: 0 }],
  });
  say(
    { page: told?.page ?? "", device: null, name: "MacBook Air", pictures: 1, files: 0 },
    { ...pro, pictures: 1, files: 0 },
  );
  await expect.poll(lines).toEqual([`1 picture waits on MacBook Pro.${WITHOUT_ONE}`]);
  // Typing sends nothing more.
  await userEvent.click(page.elementLocator(field()));
  await userEvent.keyboard(" words");
  await expect.poll(() => field().value).toContain("words");
  expect(bridge.requests("inf:cards:waiting-here")).toHaveLength(1);
});

import type { NotificationsHere } from "@shared/browserPush";
import type { Card } from "@shared/cards";
import { FILE_WORDS } from "@shared/composer";
import type { ThisMac } from "@shared/devices";
import { setCurrentLanguage } from "@shared/i18n/current";
import { textDirection } from "@shared/i18n/languages";
import * as m from "@shared/i18n/messages.generated";
import { IN_BROWSER_ATTRIBUTE, PLATFORM_ATTRIBUTE } from "@shared/platform";
import { SMALLEST_WINDOW } from "@shared/smallestWindow";
import type { TaskBoard } from "@shared/tasks";
import { expect, test } from "vitest";
import { commands, page, userEvent } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { fakeBridge } from "./bridge";
import { afterNextFrame } from "./devicesTab";
import { seededHome, subscribed } from "./freshHome";
import { messageBox } from "./prompt";
import {
  answerStack,
  bodyDrawn,
  inCardBody,
  inFrameTitled,
  inShown,
  pickFromCardMenu,
  shownEntry,
  stageAtRest,
} from "./stack";
import { openWindow } from "./window";

/**
 * From the approved plan for opening the first mate in a browser, part 4: "a
 * phone-width browser shows the iPhone app's screens from PhoneView, in every
 * language, and the window keeps its desktop layout from 960 wide"
 * (docs/browser-door.md, "On a phone's screen"). One paired window through
 * its tabs, its cards, Settings by key, every language, and the two widths.
 *
 * Then a long merge card, from the approved plan on INF-24186, part
 * "footer-follows-words": the footer comes after the words when it and the
 * top line take more than a quarter of the stage, and otherwise stays at the
 * card's foot, as in the iPhone app.
 *
 * Then the same plan's part "bars-step-aside": reading a card on steps the
 * bars aside by the phone apps' one rule (`src/renderer/src/phone/phoneChrome.ts`,
 * whose every case is phoneChrome.test.ts's), the words keep their place, and
 * the message box rests on one line beside a card.
 */

const PHONE = { width: 393, height: 852 };
const TITLES = ["Alpha", "Bravo", "Charlie"];
const PAIRED: ThisMac = {
  role: "view",
  name: "Studio Mac",
  address: "localhost:47624",
  joinedAt: 0,
  contact: "in-reach",
  readOnly: null,
  heardAt: 1,
  caughtUp: 0,
};

const one = (selector: string): HTMLElement => {
  const found = document.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`The window drew no ${selector}`);
  return found;
};
const tab = (name: string) => page.getByRole("tab", { name, exact: true });
const button = (name: string) => page.getByRole("button", { name, exact: true });
const cardTitle = () => shownEntry()?.querySelector("[data-card-title]")?.textContent;

const MERGE = "fix(merge): read risk limits and review conditions together";
const paragraph = (n: number) =>
  `<p>Paragraph ${n}. A merge direction can hold two risk rules, so a change that meets either one goes on without asking, and one that meets neither still asks. The reading keeps each rule whole and names the one it used.</p>`;
const WORDS = Array.from({ length: 18 }, (_, index) => paragraph(index + 1)).join("");
/** The phone's page, and the least room its words keep with the bars in place and while reading, px (INF-24186's plan). */
const ROOMS = [
  { width: 402, height: 690, words: 460, reading: 610 },
  { width: 402, height: 620, words: 390, reading: 540 },
  { width: 375, height: 553, words: 325, reading: 475 },
];

const rect = (selector: string) => inShown(selector).getBoundingClientRect();
const scroller = () => inShown("[data-card-body]");

/** The shown card as it is drawn now: its scroller reaches past it, under the page's bars. */
function cardEdges(): { top: number; bottom: number } {
  const plate = inShown("[data-card-plate]");
  const drawn = window.getComputedStyle(plate, "::before");
  const box = plate.getBoundingClientRect();
  return {
    top: box.top + plate.clientTop + Number.parseFloat(drawn.top),
    bottom: box.bottom - plate.clientTop - Number.parseFloat(drawn.bottom),
  };
}

const reading = () => document.documentElement.hasAttribute("data-phone-reading");

/** Once the bars have gone or come back all the way. */
async function barsStill(): Promise<void> {
  await afterNextFrame();
  await expect
    .poll(() => document.getAnimations().filter((each) => each instanceof CSSTransition).length)
    .toBe(0);
}

/** A tap on the card's top line, which brings the bars back. */
async function barsBack(): Promise<void> {
  inShown("[data-card-head]").click();
  await barsStill();
  expect(reading()).toBe(false);
}

/** The height in which the shown card's words can be read: its page's part of the card that nothing covers. */
function wordsInSight(): number {
  const card = cardEdges();
  const words = rect("[data-card-body] iframe");
  const top = Math.max(card.top, words.top, rect("[data-card-head]").bottom);
  return Math.min(card.bottom, words.bottom, rect("[data-card-foot]").top) - top;
}

async function scrolledTo(top: number): Promise<void> {
  scroller().scrollTop = top;
  await afterNextFrame();
}

/** A reply of five lines, as Shift+Return types it. */
const FIVE_LINES =
  "One{Shift>}{Enter}{/Shift}Two{Shift>}{Enter}{/Shift}Three{Shift>}{Enter}{/Shift}Four{Shift>}{Enter}{/Shift}Five";

/**
 * A keyboard takes so much of the page that the reply being typed fills all
 * the room under the top line. Its newest line stays in sight, also as a
 * finger that moved the words by `dragged` px lifts, which looks at the field
 * again with no size changed.
 */
async function tallReplyStaysOverKeyboard(field: HTMLElement, dragged: number): Promise<void> {
  const room = cardEdges().bottom - rect("[data-card-head]").bottom;
  await page.viewport(PHONE.width, Math.round(PHONE.height - room + field.offsetHeight));
  await stageAtRest();
  const newestLineShown = () => field.getBoundingClientRect().bottom <= cardEdges().bottom;
  await expect.poll(newestLineShown).toBe(true);
  for (let lift = 0; lift < 3; lift++) {
    scroller().scrollTop += dragged;
    await afterNextFrame();
    window.dispatchEvent(new PointerEvent("pointerup"));
    await afterNextFrame();
    await afterNextFrame();
    expect(newestLineShown()).toBe(true);
  }
  expect(document.activeElement).toBe(field);
}

/**
 * A finger across the shown card's title for `took` ms, in the touches a phone
 * sends. The touches carry their own times: sent at once they would all be a
 * flick, which turns a card however short its way.
 */
function swipe(dx: number, took: number): void {
  const from = shownEntry()?.querySelector<HTMLElement>("[data-card-title]");
  if (!from) throw new Error("The shown card drew no title");
  const box = from.getBoundingClientRect();
  const at = (x: number) =>
    new Touch({ identifier: 1, target: from, screenX: x, screenY: box.top, clientX: x });
  const since = performance.now();
  const send = (type: string, touches: Touch[], after: number) => {
    const event = new TouchEvent(type, { bubbles: true, cancelable: true, touches });
    Object.defineProperty(event, "timeStamp", { value: since + after });
    from.dispatchEvent(event);
  };
  const start = PHONE.width / 2;
  send("touchstart", [at(start)], 0);
  for (let step = 1; step <= 5; step++)
    send("touchmove", [at(start + (dx * step) / 5)], (took * step) / 5);
  send("touchend", [], took);
}

test("a phone's browser draws the iPhone app's screens, and the desktop layout from 960 wide", {
  timeout: 120_000,
}, async () => {
  document.documentElement.setAttribute(PLATFORM_ATTRIBUTE, "darwin");
  document.documentElement.setAttribute(IN_BROWSER_ATTRIBUTE, "");
  const notes = subscribed(await seededHome({ titles: TITLES }));
  const home = subscribed(
    await seededHome({
      titles: TITLES,
      merge: {
        title: MERGE,
        body: WORDS,
        replies: ["Does either rule pass a change?", "Yes, and the card names the rule it used."],
      },
    }),
  );
  const bridge = fakeBridge(notes);
  answerStack(bridge, notes);
  bridge.answer("inf:devices:this-mac", PAIRED);
  bridge.answer("inf:cards:seen", { ok: true });
  let notifies: NotificationsHere["state"] = "ask";
  bridge.answer("inf:browsers:notifications-here", () => ({ state: notifies }));
  bridge.answer("inf:browsers:notify-here", () => {
    notifies = "on";
    return { state: notifies };
  });
  // While `down`, a finger is still on the glass: the browser has not said the scroll is over.
  let down = false;
  const hold = (event: Event) => {
    if (down) event.stopImmediatePropagation();
  };
  window.addEventListener("scrollend", hold, true);
  await page.viewport(PHONE.width, PHONE.height);
  await openWindow(bridge);
  await expect.element(tab(m.phoneTabHome())).toHaveAttribute("aria-selected", "true");

  // Section: Home is one card in a phone's width, with no rail beside it, and opening it raises no keyboard.
  await expect.poll(cardTitle).toBe(TITLES[0]);
  await stageAtRest();
  expect(document.querySelector("[data-rail]")).toBeNull();
  expect(document.documentElement.scrollWidth).toBe(PHONE.width);
  const card = shownEntry()?.getBoundingClientRect();
  expect(card?.left).toBeGreaterThanOrEqual(0);
  expect(card?.right).toBeLessThanOrEqual(PHONE.width);
  expect(document.activeElement).not.toBe(messageBox());

  // Section: a slow swipe turns the card only past a third of it, and the arrow turns it back.
  swipe(-60, 1000);
  await afterNextFrame();
  await stageAtRest();
  expect(cardTitle()).toBe(TITLES[0]);
  swipe(-200, 1000);
  await expect.poll(cardTitle).toBe(TITLES[1]);
  await stageAtRest();
  await userEvent.click(button(m.uiCardStackPrevious()));
  await expect.poll(cardTitle).toBe(TITLES[0]);

  // Section: the tabs are one Tab stop the arrows move along, and Home behind another tab takes no key.
  tab(m.phoneTabHome()).element().focus();
  await userEvent.keyboard("{End}");
  const last = [...document.querySelectorAll("[data-phone-tab]")].at(-1);
  expect(document.activeElement).toBe(last);
  await userEvent.click(tab(m.phoneTabActivity()));
  await expect.element(page.getByText(m.phoneActivityEmpty())).toBeVisible();
  expect(one("[data-stage]").closest("[inert]")).not.toBeNull();

  // Section: Settings by key: a row opens its page, Back returns to the row, and Done to the gear.
  const gear = one("button[data-phone-settings]");
  gear.focus();
  await userEvent.keyboard("{Enter}");
  const sheet = page.getByRole("dialog", { name: m.phoneCommonSettings(), exact: true });
  await expect.element(sheet).toBeVisible();
  one("[data-phone-open=usage]").focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("heading", { name: m.panelSettingsUsage() })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => document.activeElement).toBe(one("[data-phone-open=usage]"));

  // Section: This phone turns on the browser's own notifications by key, as the iPhone app's page does.
  await userEvent.click(page.getByRole("radio", { name: m.phoneSettingsThisPhone(), exact: true }));
  const notifications = () => one("[data-phone-open=notifications]");
  await expect.poll(() => notifications().textContent).toContain(m.phoneSettingsStateOff());
  notifications().focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => document.activeElement?.textContent).toBe(m.devicesBrowserNotifyTurnOn());
  await userEvent.keyboard("{Enter}");
  await expect.element(button(m.devicesBrowserNotifyTurnOn())).not.toBeInTheDocument();
  await expect.poll(() => document.activeElement).toBe(one("[data-phone-back]"));
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => notifications().textContent).toContain(m.phoneSettingsStateOn());
  await userEvent.click(
    page.getByRole("radio", { name: m.phoneSettingsSideFirstMate(), exact: true }),
  );
  await userEvent.keyboard("{Escape}");
  await expect.element(sheet).not.toBeInTheDocument();
  await expect.poll(() => document.activeElement).toBe(gear);

  // Section: every language names the tabs and Settings in its own words, inside the phone's width.
  await userEvent.keyboard("{Enter}");
  await expect.element(sheet).toBeVisible();
  for (const tag of m.CATALOG_LANGUAGES) {
    document.documentElement.lang = tag;
    document.documentElement.dir = textDirection(tag);
    setCurrentLanguage(tag);
    await afterNextFrame();
    await expect
      .element(page.getByRole("dialog", { name: m.phoneCommonSettings(), exact: true }))
      .toBeVisible();
    expect(one("[data-phone-tab=home]").getAttribute("aria-label")).toBe(m.phoneTabHome());
    expect(document.documentElement.scrollWidth).toBe(PHONE.width);
    const list = one("[data-phone-settings=list]");
    expect(list.scrollWidth).toBe(list.clientWidth);
  }
  document.documentElement.lang = "en";
  document.documentElement.dir = "ltr";
  setCurrentLanguage("en");
  await userEvent.keyboard("{Escape}");
  await expect.element(sheet).not.toBeInTheDocument();

  // Section: at the desktop's smallest window, the desktop layout; one pixel under it, the phone again.
  // Each width is read by what the one before it did not show, so the old layout never passes for the new.
  await page.viewport(SMALLEST_WINDOW.width, SMALLEST_WINDOW.height);
  await expect.poll(() => document.querySelector("[data-phone-tab]")).toBeNull();
  await expect.element(button(m.shellTopBarSettings())).toBeVisible();
  await expect.poll(cardTitle).toBe(TITLES[0]);
  await page.viewport(SMALLEST_WINDOW.width - 1, SMALLEST_WINDOW.height);
  await expect.element(tab(m.phoneTabHome())).toBeVisible();

  // Section: the merge card arrives at a phone's size, its checks, risk, three buttons and two replies drawn.
  await page.viewport(PHONE.width, PHONE.height);
  // A note with words to read on, over a footer short enough to stay, and one of a few lines.
  const cards = (home["inf:cards:list"] as Card[]).map((card) =>
    card.title === TITLES[0]
      ? { ...card, body: WORDS }
      : card.title === TITLES[1]
        ? { ...card, body: [1, 2, 3].map(paragraph).join("") }
        : card,
  );
  const threads = home["inf:cards:thread"];
  if (!threads) throw new Error("The seeded home read no thread");
  bridge.answer("inf:cards:thread", threads);
  bridge.answer("inf:card-links:card", { shareable: false, closed: false });
  const board = home["inf:tasks:board"] as TaskBoard;
  bridge.push("inf:tasks", { ...board, seq: board.seq + 1 });
  bridge.push("inf:cards", cards);
  // The phone's pager goes round, so one step back is the last card.
  await userEvent.click(tab(m.phoneTabHome()));
  await expect.poll(() => one("[data-phone-pager]").textContent).toContain(`1/${cards.length}`);
  await userEvent.click(button(m.uiCardStackPrevious()));
  await expect.poll(cardTitle).toBe(MERGE);
  await stageAtRest();
  await bodyDrawn(MERGE);

  // Section: at each size the words take the card under one top line, with the footer and then the replies after them.
  for (const { width, height, words, reading: reads } of ROOMS) {
    await page.viewport(width, height);
    await stageAtRest();
    await scrolledTo(0);
    const card = rect("[data-response-card]");
    expect(scroller().scrollWidth).toBe(scroller().clientWidth);
    // A finger's scroll starts with a small step.
    await scrolledTo(4);
    await scrolledTo(rect("[data-card-lead]").bottom - rect("[data-card-head]").bottom + 120);
    await barsStill();
    expect(reading()).toBe(true);
    expect(wordsInSight()).toBeGreaterThanOrEqual(reads);
    await barsBack();
    // The card's own hairline stands over its top line.
    expect(rect("[data-card-head]").top).toBeCloseTo(cardEdges().top + 1, 0);
    const line = ["[data-card-key]", "[data-card-head] [data-card-leave]"].map(rect);
    for (const part of line) {
      expect(part.top).toBeGreaterThanOrEqual(rect("[data-card-head]").top);
      expect(part.bottom).toBeLessThanOrEqual(rect("[data-card-head]").bottom);
    }
    expect(line[0]?.right).toBeLessThanOrEqual(line[1]?.left ?? 0);
    expect(wordsInSight()).toBeGreaterThanOrEqual(words);

    await scrolledTo(scroller().scrollHeight);
    const parts = [
      "[data-card-body] iframe",
      "[data-card-facts]",
      "[data-card-comment-row]",
      "[data-card-actions]",
      "[data-card-thread-below]",
    ].map(rect);
    for (const [index, part] of parts.slice(1).entries())
      expect(part.top).toBeGreaterThanOrEqual((parts[index]?.bottom ?? 0) - 1);
    // A scroll stops on a whole pixel.
    expect(parts.at(-1)?.bottom).toBeLessThan(card.bottom + 1);
  }

  // Section: a reply being typed keeps its field in sight as a keyboard takes the page's foot, and leaves the footer in place.
  await page.viewport(PHONE.width, PHONE.height);
  await stageAtRest();
  const field = inShown("[data-card-comment-row] textarea") as HTMLTextAreaElement;
  await userEvent.click(field);
  await userEvent.keyboard("Hold it until{Shift>}{Enter}{Enter}{/Shift}Friday");
  await page.viewport(PHONE.width, PHONE.height - 336);
  const fieldInSight = () => {
    const at = field.getBoundingClientRect();
    return at.top >= rect("[data-card-head]").bottom && at.bottom <= cardEdges().bottom;
  };
  await expect.poll(fieldInSight).toBe(true);
  expect(document.activeElement).toBe(field);
  expect(shownEntry()?.querySelector("[data-card-foot-follows]")).not.toBeNull();
  await page.viewport(PHONE.width, PHONE.height);
  await stageAtRest();
  await userEvent.fill(field, "");
  await userEvent.keyboard(FIVE_LINES);
  await tallReplyStaysOverKeyboard(field, 4);
  await userEvent.fill(field, "");
  field.blur();
  await page.viewport(PHONE.width, PHONE.height);
  await stageAtRest();

  // Section: a revision that adds a line under the title leaves the words being read where they stood.
  // Safari has no scroll anchoring of its own, so the card's own place is what holds them.
  const unanchored = document.createElement("style");
  unanchored.textContent = "[data-card-body] { overflow-anchor: none; }";
  document.head.append(unanchored);
  const sixth = async () =>
    rect("[data-card-body] iframe").top +
    (await inCardBody(
      MERGE,
      () => document.querySelectorAll("p")[5]?.getBoundingClientRect().top ?? 0,
    ));
  await scrolledTo(900);
  const lead = rect("[data-card-lead]").height;
  const read = await sixth();
  const longer = cards.map((card) =>
    card.title === MERGE
      ? {
          ...card,
          body: card.body.replace("Paragraph 10.", "Paragraph 10, revised."),
          changes: { at: Date.now(), added: 1, removed: 0, rewritten: false, marks: [] },
        }
      : card,
  );
  bridge.push("inf:cards", longer);
  await expect
    .poll(() => inCardBody(MERGE, () => document.body.innerText))
    .toContain("Paragraph 10, revised.");
  await expect.poll(() => rect("[data-card-lead]").height).toBeGreaterThan(lead);
  await stageAtRest();
  await expect.poll(async () => Math.abs((await sixth()) - read)).toBeLessThan(1);
  unanchored.remove();

  // Section: Find brings its match clear of the top line.
  await scrolledTo(scroller().scrollHeight);
  await pickFromCardMenu(m.uiCardFind());
  const find = page.getByRole("textbox", { name: m.uiCardFindField(), exact: true });
  await expect.element(find).toHaveFocus();
  await userEvent.fill(find, "Paragraph 3");
  await userEvent.keyboard("{Enter}");
  const match = async () => {
    const top = await inCardBody(
      MERGE,
      () => document.querySelectorAll("p")[2]?.getBoundingClientRect().top ?? 0,
    );
    return rect("[data-card-body] iframe").top + top;
  };
  await expect
    .poll(async () => {
      const top = await match();
      return top >= rect("[data-card-head]").bottom && top < cardEdges().bottom;
    })
    .toBe(true);
  await userEvent.keyboard("{Escape}");

  // Section: Find brings a match in the checks into sight from the card's top, where they are wholly out of sight.
  await scrolledTo(0);
  expect(rect("[data-card-facts]").top).toBeGreaterThan(cardEdges().bottom);
  await pickFromCardMenu(m.uiCardFind());
  await expect.element(find).toHaveFocus();
  await userEvent.keyboard("2,342");
  const inChecks = () =>
    inFrameTitled(`${MERGE} facts`, () => {
      const range = [...(CSS.highlights.get("inf-find-current") ?? [])][0] as Range | undefined;
      const box = range?.getBoundingClientRect();
      return box ? { top: box.top, bottom: box.bottom } : null;
    });
  await expect
    .poll(async () => {
      const found = await inChecks();
      const page = rect("[data-card-facts] iframe").top;
      return (
        found !== null &&
        page + found.top >= rect("[data-card-head]").bottom &&
        page + found.bottom <= cardEdges().bottom
      );
    })
    .toBe(true);
  await userEvent.keyboard("{Escape}");

  // Section: focus in a footer that follows the words, hidden bars or not, brings what it reached into sight.
  await stageAtRest();
  /** Focuses a part of the footer out of sight below, with the words at `from`. */
  const focusBelow = async (part: string, from: number) => {
    await scrolledTo(0);
    await scrolledTo(4);
    await scrolledTo(from);
    await barsStill();
    expect(reading()).toBe(from > 40);
    const control = inShown(part);
    expect(rect(part).top).toBeGreaterThan(cardEdges().bottom);
    control.focus();
    await afterNextFrame();
    await barsStill();
    expect(reading()).toBe(false);
    expect(rect(part).top).toBeGreaterThanOrEqual(rect("[data-card-head]").bottom);
    expect(rect(part).bottom).toBeLessThanOrEqual(cardEdges().bottom);
    control.blur();
  };
  const footerButton = "[data-card-actions] button";
  await focusBelow(footerButton, 200);
  await focusBelow("[data-card-comment-row] textarea", 200);

  // Section: so it does short of the card's end, over a long thread: the scroll to a button is no reading on.
  const cardId = cards.find((card) => card.title === MERGE)?.id ?? "";
  bridge.push("inf:cards:thread", {
    cardId,
    messages: (useShellStore.getState().threads[cardId] ?? []).map((message) => ({
      ...message,
      text: `${message.text} `.repeat(60),
    })),
  });
  await expect
    .poll(() => rect("[data-card-thread-below]").height)
    .toBeGreaterThan(1.5 * PHONE.height);
  await stageAtRest();
  for (const from of [200, 4]) {
    await focusBelow(footerButton, from);
    expect(rect("[data-card-thread-below]").bottom).toBeGreaterThan(cardEdges().bottom + 200);
  }

  // Section: a note's short footer stays at the card's foot, wherever its words stand.
  await userEvent.click(button(m.uiCardStackNext()));
  await expect.poll(cardTitle).toBe(TITLES[0]);
  await stageAtRest();
  expect(shownEntry()?.querySelector("[data-card-foot-follows]")).toBeNull();
  expect(rect("[data-card-foot]").bottom).toBeCloseTo(cardEdges().bottom - 1, 0);

  // Section: Space reads on by the room the top line and that footer leave, so no line is passed unseen.
  const room = rect("[data-card-foot]").top - rect("[data-card-head]").bottom;
  await scrolledTo(0);
  scroller().focus();
  await userEvent.keyboard(" ");
  await expect.poll(() => scroller().scrollTop).toBeGreaterThan(room / 2);
  await stageAtRest();
  expect(scroller().scrollTop).toBeLessThanOrEqual(room);

  // Section: under a footer that stays, a tall reply over the keyboard leaves the words where they were read.
  await scrolledTo(300);
  const noteField = inShown("[data-card-comment-row] textarea");
  await userEvent.click(noteField);
  await userEvent.keyboard(FIVE_LINES);
  await tallReplyStaysOverKeyboard(noteField, 0);
  expect(scroller().scrollTop).toBe(300);
  await userEvent.fill(noteField, "");
  noteField.blur();
  await page.viewport(PHONE.width, PHONE.height);
  await stageAtRest();

  const bar = () => one(".phone-top").getBoundingClientRect();
  const foot = () => one(".phone-foot").getBoundingClientRect();
  const wordsAt = () => rect("[data-card-body] iframe").top;
  const count = () => inShown("[data-card-count]");
  const height = () => window.innerHeight;
  const end = () => scroller().scrollHeight - scroller().clientHeight;
  /** Starts at the top with every bar shown, then reads on to `to`. */
  const readTo = async (to: number) => {
    await scrolledTo(0);
    await scrolledTo(to);
    await barsStill();
    expect(reading()).toBe(true);
  };

  // Section: 40 px of unbroken scroll down hides the bars; a change of direction starts it again.
  await scrolledTo(0);
  const words = wordsAt();
  const atRest = cardEdges();
  expect(shownEntry()?.querySelector("[data-card-foot-follows]")).toBeNull();
  await scrolledTo(39);
  expect(reading()).toBe(false);
  await scrolledTo(38);
  await scrolledTo(77);
  expect(reading()).toBe(false);
  await scrolledTo(78);
  expect(reading()).toBe(true);
  await barsStill();
  expect(bar().bottom).toBeLessThanOrEqual(0);
  expect(foot().top).toBeGreaterThan(height() - 1);
  expect(cardEdges().top).toBeCloseTo(8, 0);
  expect(cardEdges().bottom).toBeCloseTo(height() - 8, 0);
  // Its buttons went with them, and the words moved by the scroll alone.
  expect(rect("[data-card-foot]").top).toBeGreaterThanOrEqual(cardEdges().bottom - 1);
  expect(wordsAt()).toBeCloseTo(words - 78, 0);

  // Section: the top line then says which card this is; a key that does not fit whole beside it goes.
  expect(count().textContent).toBe("1/4");
  expect(count().checkVisibility()).toBe(true);

  // Section: hidden bars are still there for a screen reader, and focus on one brings them back.
  const settings = button(m.phoneCommonSettings());
  expect(settings.element().closest("[aria-hidden], [inert], [hidden]")).toBeNull();
  (settings.element() as HTMLElement).focus();
  await barsStill();
  expect(reading()).toBe(false);
  expect(cardEdges()).toEqual(atRest);
  expect(count().checkVisibility()).toBe(false);
  expect(wordsAt()).toBeCloseTo(words - 78, 0);

  // Section: focus on a button of the footer that went aside brings it back, and the words stay.
  await readTo(400);
  const held = wordsAt();
  inShown("[data-card-actions] button").focus();
  await barsStill();
  await afterNextFrame();
  expect(reading()).toBe(false);
  expect(wordsAt()).toBeCloseTo(held, 0);
  expect(rect("[data-card-foot]").bottom).toBeCloseTo(atRest.bottom - 1, 0);

  // Section: a page up from a reading card passes no line unseen under the bars and the footer it brings back.
  for (const key of ["{PageUp}", "{Shift>} {/Shift}"]) {
    await readTo(900);
    const firstLine = rect("[data-card-head]").bottom - wordsAt();
    scroller().focus({ preventScroll: true });
    expect(reading()).toBe(true);
    await userEvent.keyboard(key);
    await expect.poll(reading).toBe(false);
    await stageAtRest();
    await barsStill();
    expect(wordsAt() + firstLine).toBeGreaterThan(rect("[data-card-head]").bottom + 100);
    expect(wordsAt() + firstLine).toBeLessThanOrEqual(rect("[data-card-foot]").top);
  }

  // Section: 24 px up, the card's top, a tap on its top line, a new window size and the page coming forward.
  await readTo(400);
  await scrolledTo(377);
  expect(reading()).toBe(true);
  await scrolledTo(376);
  expect(reading()).toBe(false);
  await readTo(50);
  await scrolledTo(30);
  expect(reading()).toBe(true);
  await scrolledTo(8);
  expect(reading()).toBe(false);
  await readTo(400);
  await barsBack();
  await readTo(400);
  await page.viewport(PHONE.width, PHONE.height - 20);
  await expect.poll(reading).toBe(false);
  await page.viewport(PHONE.width, PHONE.height);
  await stageAtRest();
  await readTo(400);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(reading()).toBe(false);

  // Section: near the end the footer and the bottom bar ride in with the scroll; the top bar waits for rest.
  await readTo(400);
  down = true;
  await scrolledTo(end() - 30);
  await barsStill();
  expect(foot().top).toBeCloseTo(height() - foot().height + 30, 0);
  expect(cardEdges().bottom).toBeCloseTo(atRest.bottom + 30, 0);
  expect(rect("[data-card-foot]").bottom).toBeCloseTo(atRest.bottom + 30 - 1, 0);
  expect(bar().bottom).toBeLessThanOrEqual(0);
  await scrolledTo(end());
  const lastLine = wordsAt();
  down = false;
  scroller().dispatchEvent(new Event("scrollend"));
  await barsStill();
  expect(reading()).toBe(false);
  expect(bar().top).toBe(0);
  expect(wordsAt()).toBeCloseTo(lastLine, 0);

  // Section: the message box rests on one line with no Add files; focus brings them back, and the draft stays.
  const box = () => messageBox() as HTMLTextAreaElement;
  const addFiles = () =>
    one("[data-prompt-dock]").querySelector(`button[aria-label="${FILE_WORDS.add}"]`);
  const oneLine = box().offsetHeight;
  expect(addFiles()).toBeNull();
  expect(one(".phone-pager").getBoundingClientRect().bottom).toBeCloseTo(
    one("[data-voice-input-shell]").getBoundingClientRect().bottom,
    0,
  );
  await userEvent.click(box());
  await expect.poll(addFiles).not.toBeNull();
  await userEvent.keyboard("One{Shift>}{Enter}{/Shift}Two");
  expect(box().offsetHeight).toBeGreaterThan(oneLine);
  // A field being typed in holds them.
  await scrolledTo(0);
  await scrolledTo(300);
  expect(reading()).toBe(false);
  box().blur();
  await expect.poll(addFiles).toBeNull();
  expect(box().value).toBe("One\nTwo");
  expect(box().offsetHeight).toBe(oneLine);
  await userEvent.fill(box(), "");
  box().blur();
  await expect.poll(addFiles).toBeNull();

  // Section: a live call holds them, one on another device too.
  bridge.push("inf:call:now", { call: { callId: "call-studio", device: "Studio" } });
  await expect.poll(() => document.querySelector('[data-other-call="row"]')).not.toBeNull();
  await scrolledTo(0);
  await scrolledTo(300);
  expect(reading()).toBe(false);
  bridge.push("inf:call:now", {
    call: null,
    ended: { callId: "call-studio", reason: "hung-up" },
  });
  await expect.poll(() => document.querySelector('[data-other-call="row"]')).toBeNull();

  // Section: Undo, which stands on the bottom bar, holds them while the choice waits.
  useShellStore.setState({
    waitingPress: {
      press: "harbour",
      card: { id: "answered" },
      since: null,
      left: 4_000,
      label: "Got it",
    },
  });
  await expect.poll(() => document.querySelector("[data-phone-undo]")).not.toBeNull();
  await scrolledTo(0);
  await scrolledTo(300);
  expect(reading()).toBe(false);
  useShellStore.setState({ waitingPress: null });
  await expect.poll(() => document.querySelector("[data-phone-undo]")).toBeNull();

  // Section: while the line about reaching the computer shows, the top bar stays and the rest goes.
  await stageAtRest();
  bridge.push("inf:devices:this-mac", { ...PAIRED, contact: "lost" });
  await expect.poll(() => document.querySelector("[data-phone-reach]")).not.toBeNull();
  await stageAtRest();
  const under = cardEdges().top;
  await readTo(400);
  expect(bar().top).toBe(0);
  expect(cardEdges().top).toBeCloseTo(under, 0);
  expect(foot().top).toBeGreaterThan(height() - 1);
  expect(rect("[data-card-foot]").top).toBeGreaterThanOrEqual(cardEdges().bottom - 1);
  bridge.push("inf:devices:this-mac", PAIRED);
  await expect.poll(() => document.querySelector("[data-phone-reach]")).toBeNull();

  // Section: the next card opens at its top with every bar back, and a short one hides nothing.
  await readTo(400);
  (button(m.uiCardStackNext()).element() as HTMLElement).click();
  await expect.poll(cardTitle).toBe(TITLES[1]);
  await bodyDrawn(TITLES[1] as string);
  await stageAtRest();
  await barsStill();
  expect(reading()).toBe(false);
  expect(scroller().scrollTop).toBe(0);
  expect(rect("[data-card-head]").top).toBeCloseTo(cardEdges().top + 1, 0);
  // Heights alone: at another width the words wrap anew, and their page says its new height only later.
  await page.viewport(PHONE.width, 500);
  await stageAtRest();
  await page.viewport(PHONE.width, 500 + end() - 118);
  await stageAtRest();
  expect(end()).toBeLessThan(120);
  await scrolledTo(2);
  await scrolledTo(42);
  // Far enough to hide them, and not yet where the bottom bar rides back in.
  expect(end() - 42).toBeGreaterThan(inShown('[data-card-room="foot"]').offsetHeight);
  await barsStill();
  expect(reading()).toBe(false);
  await page.viewport(PHONE.width, PHONE.height);

  // Section: with motion reduced the bars fade where they stand.
  await userEvent.click(button(m.uiCardStackPrevious()));
  await expect.poll(cardTitle).toBe(TITLES[0]);
  await stageAtRest();
  await commands.emulateReducedMotion("reduce");
  const footerStood = rect("[data-card-foot]").bottom;
  await readTo(400);
  for (const each of [one(".phone-top"), one(".phone-foot"), inShown("[data-card-foot]")]) {
    const drawn = window.getComputedStyle(each);
    expect(drawn.opacity).toBe("0");
    expect([drawn.transitionProperty, drawn.transitionDuration]).toEqual(["opacity", "0.16s"]);
  }
  expect(rect("[data-card-foot]").bottom).toBeCloseTo(footerStood, 0);
  expect([bar().top, foot().bottom]).toEqual([0, height()]);
  await barsBack();
  expect(window.getComputedStyle(one(".phone-foot")).opacity).toBe("1");
  await commands.emulateReducedMotion("no-preference");

  // Section: the desktop layout keeps its card, its bars and its message box as they were.
  await page.viewport(SMALLEST_WINDOW.width, SMALLEST_WINDOW.height);
  await expect.poll(() => document.querySelector("[data-phone-tab]")).toBeNull();
  await expect.poll(cardTitle).toBe(TITLES[0]);
  await stageAtRest();
  await scrolledTo(300);
  expect(reading()).toBe(false);
  expect(
    document.querySelector("[data-card-room], [data-card-plate], [data-card-count]"),
  ).toBeNull();
  expect(addFiles()).not.toBeNull();
  window.removeEventListener("scrollend", hold, true);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});

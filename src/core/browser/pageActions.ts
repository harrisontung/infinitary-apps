import { realpath, stat } from "node:fs/promises";
import { basename, resolve, sep } from "node:path";
import { appTool } from "../axi/appToolWords";
import type { HostBrowserEntry, HostBrowserPage, HostFileChooser } from "../host";
import { type Browser, type BrowsersCore, pageWords, quoted } from "./browserRecord";
import { browserCommand } from "./commandWords";
import {
  answer,
  type BrowserActInput,
  type BrowserAnswer,
  DID_NAME_MAX,
  HIDDEN_PAGE_WORDS,
  invalid,
  labelOf,
  nameOf,
  refused,
  TOP,
  WAIT_POLL_MS,
} from "./crewmateCommands";
import { BROWSER_KEYS, type BrowserKey } from "./keys";
import type { RefEntry } from "./outline";
import { clip } from "./pageNotices";

function optionsOf(browser: Browser, options: readonly string[]): string {
  return options.map((option) => quoted(pageWords(browser, option))).join(", ") || "none";
}

// i18n-exempt: a command answer served to the crewmate, not shown to a person
const MAY_HOLD =
  "it may hold the old text, the new text or a mix. Clearing a code editor or entering a single line first enters 0 on two lines as a test, and those may be left in it too. Check what the page shows, and save or send nothing from it until it is right.";

// i18n-exempt: the last action's line, which every action words in English for the crewmate's answers
const unconfirmedIn = (entry: RefEntry) => `could not confirm the text in ${nameOf(entry)}`;

/**
 * Refuse an action whose code editor did not read back as the text entered
 * (docs/task-browser.md, "A code editor"). `stopped` says what was not done after it.
 */
function unconfirmed(browser: Browser, entry: RefEntry, stopped = ""): BrowserAnswer {
  browser.did = unconfirmedIn(entry);
  // i18n-exempt: a command answer served to the crewmate, not shown to a person
  return refused(
    `${stopped}Could not confirm the text in ${labelOf(entry)}: this code editor could not be read back as exactly what was asked, so ${MAY_HOLD}`,
  );
}

/**
 * A crewmate's actions on its task's page (docs/task-browser.md, "What a
 * crewmate does on a page"): click, type, choose, press, scroll, hover,
 * fill, drag and attach a file, each with real input at a control's place,
 * then a wait for the page to answer before the answer reads it again.
 */

/** After an action, a moment for the page to answer it before it is read again. */
const ACT_SETTLE_MS = 250;
/**
 * How long a click on a link, Enter, or a submitted field waits for the
 * address or title to change, including a move that does not load a new
 * document. Polled at `WAIT_POLL_MS`.
 */
const SOFT_NAV_POLLS = 16;
/** How long any other click waits for a move that starts after the first moment. */
const CLICK_NAV_POLLS = 8;
/** How long a list just opened has to show its options. */
const OPEN_POLLS = 8;
/** Polls after the address or title changes, for the page to finish drawing. */
const POST_NAV_POLLS = 2;

export class PageActions {
  constructor(private readonly core: BrowsersCore) {}

  async act(taskId: string, input: BrowserActInput): Promise<BrowserAnswer> {
    const commands = this.core.commands;
    const browser = this.core.browsers.get(taskId);
    if (!browser) return commands.noBrowser(taskId);
    // Nothing is pressed or typed on a page the crewmate cannot see.
    if (browser.current.hidden) return refused(HIDDEN_PAGE_WORDS);
    const actedPage = browser.current;
    const needsRef = ["click", "type", "select", "set", "hover", "drag"].includes(input.action);
    if (needsRef && !input.ref)
      return invalid(`${input.action} needs the ref of what to ${input.action}.`);
    let entry: RefEntry | undefined;
    // The book the ref came from: what the crewmate types is noted there, and goes with it.
    const refs = browser.current.refs;
    if (input.ref) {
      entry = refs.resolve(input.ref);
      if (!entry) return refused(commands.refusedRef(taskId, browser, input.ref));
    }
    let destination: RefEntry | undefined;
    if (input.action === "drag") {
      if (!input.to) return invalid("drag needs to: the destination element's ref.");
      destination = refs.resolve(input.to);
      if (!destination) return refused(commands.refusedRef(taskId, browser, input.to));
    }
    let upload: { chooser: HostFileChooser; paths: string[] } | undefined;
    if (input.action === "upload") {
      const chooser = actedPage.chooser;
      if (!chooser)
        return refused(
          `The page has not asked for a file. Click its file button or field first, then run ${browserCommand("upload <path>")}.`,
        );
      if (!input.files?.length)
        return invalid("upload needs the path of a file in your working copy.");
      if (!chooser.multiple && input.files.length > 1)
        return invalid("The page's file field takes one file.");
      const found = await this.workingCopyFiles(taskId, input.files);
      if ("refusal" in found) return refused(found.refusal);
      upload = { chooser, paths: found.paths };
    }
    const fields: { entry: RefEntry; text: string }[] = [];
    if (input.action === "fill") {
      if (!input.fields?.length || input.fields.length > 50)
        return invalid(
          "fill needs fields: between 1 and 50 fields, each with ref and text. It never submits a form.",
        );
      // Resolve every ref before sending any input, so a stale later field changes nothing.
      for (const field of input.fields) {
        const target = refs.resolve(field.ref);
        if (!target) return refused(commands.refusedRef(taskId, browser, field.ref));
        if (typeof field.text !== "string")
          return invalid("Each field needs text; empty text clears it.");
        fields.push({ entry: target, text: field.text });
      }
    }
    // A human check is the captain's to answer; a crewmate reads it and never uses it.
    // Whether the page is a search engine's is the crewmate's judgment, so the
    // refusal names both ways on (INF-10079).
    const checked = [entry, destination, ...fields.map((field) => field.entry)].find(
      (named) => named?.check,
    );
    if (checked?.check) {
      return refused(
        `${labelOf(checked)} is in a human check from ${checked.check}, which only the captain answers. On a search engine's page, ask no one: find pages with your web search tool instead, or, with none, with another search engine or from addresses you know. On a page your task needs, ask the captain on a card with ${appTool("emit_card")} browser_handoff.`,
      );
    }
    // A fill may end with some of its fields filled, so its answer never says it did not fill.
    // i18n-exempt: a command answer served to the crewmate, not shown to a person
    const what =
      input.action === "fill" ? "finish filling the fields" : `${input.action} on the page`;
    return commands.guarded(taskId, browser, what, async (command) => {
      const { page } = actedPage;
      const gone = (): BrowserAnswer =>
        refused(
          `${entry ? labelOf(entry) : "That element"} is not on the page now (hidden or removed); run ${browserCommand("snapshot")} to see the page as it is.`,
        );
      let lead: string;
      const before = { url: page.url(), title: page.title() };
      const moved = () =>
        browser.current !== actedPage || browser.current.refs !== refs || page.url() !== before.url;
      switch (input.action) {
        case "hover": {
          const target = entry as RefEntry;
          const box = await page.box(target.target);
          if (!box) return gone();
          browser.did = `hovered over ${nameOf(target)}`;
          await page.hover({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
          lead = `Hovered over ${labelOf(target)}.`;
          break;
        }
        case "drag": {
          const target = entry as RefEntry;
          const to = destination as RefEntry;
          if (!(await page.drag(target.target, to.target)))
            return refused(
              `Did not drag: both elements must be visible together. Read the page with ${browserCommand("snapshot")}.`,
            );
          browser.did = `dragged ${nameOf(target)} onto ${nameOf(to)}`;
          lead = `Dragged ${labelOf(target)} onto ${labelOf(to)}.`;
          break;
        }
        case "fill": {
          // i18n-exempt: a command answer served to the crewmate, not shown to a person
          command.reached = `Filled 0 of ${fields.length} fields. `;
          const nodes = await page.nodes();
          for (const field of fields) {
            const node = nodes.find((node) => node.target === field.entry.target);
            if (
              !node ||
              !(
                node.properties.editable ||
                ["textbox", "searchbox", "spinbutton"].includes(node.role)
              )
            )
              return refused(
                `${labelOf(field.entry)} is not an editable text field; no fields were filled.`,
              );
          }
          const typing = page.until(command.ends);
          // Finding a field's place scrolls the page to it, so both looks at a field end with the command.
          const isPlaced = async (target: number): Promise<boolean> => {
            const box = await typing.box(target);
            command.ends.throwIfAborted();
            return box !== null;
          };
          for (const field of fields) {
            if (!(await isPlaced(field.entry.target)))
              return refused(
                `${labelOf(field.entry)} is not on the page now; no fields were filled.`,
              );
          }
          let filled = 0;
          for (const field of fields) {
            if (moved())
              return answer(
                browser,
                `Stopped after filling ${filled} fields: the page moved. Read it before filling more.`,
              );
            if (!(await isPlaced(field.entry.target)))
              return answer(
                browser,
                `Stopped after filling ${filled} fields: ${labelOf(field.entry)} is no longer visible.`,
              );
            // i18n-exempt: a command answer served to the crewmate, not shown to a person
            command.reached = `Filled ${filled} of ${fields.length} fields; ${labelOf(field.entry)} was next, and ${MAY_HOLD} `;
            command.did = unconfirmedIn(field.entry);
            const entered = await this.enter(typing, field.entry.target, field.text);
            command.ends.throwIfAborted();
            if (!entered) {
              // i18n-exempt: a command answer served to the crewmate, not shown to a person
              const stopped = `Stopped after filling ${filled} of ${fields.length} fields. `;
              return unconfirmed(browser, field.entry, stopped);
            }
            refs.noteTyped(field.entry.target, field.text);
            filled++;
            // i18n-exempt: a command answer served to the crewmate, not shown to a person
            command.reached = `Filled ${filled} of ${fields.length} fields. `;
            // i18n-exempt: the last action's line, worded in English as every action's is
            command.did = `filled ${filled} of ${fields.length} fields`;
            browser.did = command.did;
          }
          browser.did = `filled ${filled} fields`;
          lead = `Filled ${filled} fields without submitting a form.`;
          break;
        }
        case "upload": {
          const { chooser, paths } = upload as NonNullable<typeof upload>;
          if (actedPage.chooser !== chooser)
            return refused("The page's request for a file is gone; read the page again.");
          await page.setFiles(chooser.target, paths);
          actedPage.chooser = undefined;
          const names = paths.map((path) => quoted(basename(path))).join(", ");
          browser.did = `attached ${clip(names, DID_NAME_MAX)}`;
          lead = `Attached ${names} to the page's file field from your working copy.`;
          break;
        }
        case "click": {
          const target = entry as RefEntry;
          const clicked = await this.clickAt(browser, page, target.target, () => {
            browser.did = `clicked ${nameOf(target)}`;
          });
          if (!clicked) return gone();
          lead = `Clicked ${labelOf(target)}.`;
          break;
        }
        case "set":
        case "type": {
          const target = entry as RefEntry;
          if (input.text === undefined)
            return invalid(`${input.action} needs text: what to enter.`);
          const text = input.text;
          const typing = page.until(command.ends);
          // Clearing a field presses at its middle, which in a list picks whatever is there.
          if (input.action === "set" && !text && target.role === "listbox")
            // i18n-exempt: served to a crewmate model, not shown to a person
            return refused(`${labelOf(target)} is a list of options, which cannot be cleared.`);
          // A list takes the option of that label; anything else is typed into.
          if (input.action === "set" && text) {
            const picked = await this.pick(
              browser,
              typing,
              target,
              text,
              moved,
              { orType: true },
              command.ends,
            );
            command.ends.throwIfAborted();
            if (picked.kind === "refused") return refused(picked.words);
            if (picked.kind === "chosen") {
              lead = `Chose ${quoted(text)} in ${labelOf(target)}.`;
              break;
            }
          }
          // A list takes no typed words, and a press at its middle takes whatever option sits there.
          if (target.role === "listbox")
            // i18n-exempt: served to a crewmate model, not shown to a person
            return refused(
              `${labelOf(target)} is a list whose options could not be read, so nothing was picked. Move in it with press on its ref (ArrowDown, then Enter), then run ${browserCommand("snapshot")}.`,
            );
          const clicked = await this.clickAt(browser, typing, target.target, () => {
            // i18n-exempt: a command answer served to the crewmate, not shown to a person
            command.reached = `${input.submit ? "Enter was not pressed. " : ""}Could not confirm the text in ${labelOf(target)}: ${MAY_HOLD} `;
            command.did = unconfirmedIn(target);
            refs.noteTyped(target.target, text);
          });
          if (!clicked) return gone();
          const entered = await this.enter(typing, target.target, text);
          command.ends.throwIfAborted();
          if (!entered)
            // i18n-exempt: a command answer served to the crewmate, not shown to a person
            return unconfirmed(browser, target, input.submit ? "Enter was not pressed. " : "");
          // i18n-exempt: a command answer served to the crewmate, not shown to a person
          command.reached = `Entered the text in ${labelOf(target)}${input.submit ? ", and Enter may have been pressed" : ""}. `;
          // What was typed never reaches the captain's line, only where.
          const did = `${text ? "typed into" : "cleared"} ${nameOf(target)}`;
          command.did = did;
          if (input.submit) {
            // i18n-exempt: the last action's line, worded in English as every action's is
            command.did = `${did}, and may have pressed Enter`;
            await typing.press("Enter");
            command.ends.throwIfAborted();
            // i18n-exempt: a command answer served to the crewmate, not shown to a person
            command.reached = `Entered the text in ${labelOf(target)} and pressed Enter. `;
            command.did = `${did} and pressed Enter`;
          }
          browser.did = command.did;
          lead = text
            ? `Typed into ${labelOf(target)}${input.submit ? " and pressed Enter" : ""}.`
            : `Cleared ${labelOf(target)}${input.submit ? " and pressed Enter" : ""}.`;
          break;
        }
        case "select": {
          const target = entry as RefEntry;
          if (!input.option)
            return invalid("select needs option: the label of the option to choose.");
          const picked = await this.pick(browser, page, target, input.option, moved);
          if (picked.kind === "refused") return refused(picked.words);
          if (picked.kind === "not-a-list") {
            return refused(
              `${labelOf(target)} is not a list of options; click it, then click the option you want.`,
            );
          }
          lead = `Chose ${quoted(input.option)} in ${labelOf(target)}.`;
          break;
        }
        case "press": {
          const key = BROWSER_KEYS.find(
            (known) => known.toLowerCase() === input.key?.toLowerCase(),
          );
          if (!key) return invalid(`press needs key, one of: ${BROWSER_KEYS.join(", ")}.`);
          browser.did = `pressed ${key}`;
          if (entry) await page.focus(entry.target);
          await page.press(key as BrowserKey);
          lead = entry ? `Pressed ${key} on ${labelOf(entry)}.` : `Pressed ${key}.`;
          break;
        }
        case "scroll": {
          if (entry) {
            if (!(await page.box(entry.target))) return gone();
            browser.did = `scrolled to ${nameOf(entry)}`;
            lead = `Scrolled ${labelOf(entry)} into view.`;
            break;
          }
          if (!["up", "down", "top", "bottom"].includes(input.direction ?? "")) {
            return invalid(
              "scroll needs a ref to bring into view, or direction up, down, top or bottom.",
            );
          }
          browser.did = `scrolled ${input.direction}`;
          await page.scroll(input.direction as "up" | "down" | "top" | "bottom");
          lead = `Scrolled ${input.direction}.`;
          break;
        }
        default:
          return invalid(
            "action is one of click, type, select, set, press, scroll, hover, fill, drag or upload.",
          );
      }
      await this.awaitAction(page, before, input, entry);
      return answer(browser, lead, input.action === "scroll" ? { kind: "screen" } : TOP, {
        entry: actedPage,
        refs,
      });
    });
  }

  /**
   * Choose the option of that label in the list `target` names, opening a
   * closed one first. `not-a-list` leaves the element to the caller. A command
   * that stops with its bound passes its `ends` and a page that ends with it.
   */
  private async pick(
    browser: Browser,
    page: HostBrowserEntry,
    target: RefEntry,
    option: string,
    moved: () => boolean,
    options?: { orType?: boolean },
    ends?: AbortSignal,
  ): Promise<{ kind: "chosen" | "not-a-list" } | { kind: "refused"; words: string }> {
    const refuse = (words: string) => ({ kind: "refused" as const, words });
    const gone = () =>
      refuse(
        `${labelOf(target)} is not on the page now (hidden or removed); run ${browserCommand("snapshot")} to see the page as it is.`,
      );
    const did = (words: string) => {
      // The line is the next command's once this one was answered for.
      ends?.throwIfAborted();
      browser.did = words;
    };
    const chose = () => {
      did(`chose ${quoted(clip(option, DID_NAME_MAX))} in ${nameOf(target)}`);
    };
    let chosen = await page.choose(target.target, option, options);
    const opened = chosen.kind === "closed";
    if (opened) {
      const clicked = await this.clickAt(browser, page, target.target, () => {
        did(`opened ${nameOf(target)}`);
      });
      if (!clicked) return gone();
      // The press may have moved the page, and the element number belongs to the old one.
      const stopped = () =>
        // i18n-exempt: served to a crewmate model, not shown to a person
        refuse(
          `${labelOf(target)} was opened and the page moved, so nothing was picked. Read the page with ${browserCommand("snapshot")}.`,
        );
      if (moved()) return stopped();
      // The list may draw, or fetch its options, some moments after the press.
      for (let poll = 0; poll < OPEN_POLLS; poll += 1) {
        await this.core.commands.sleep(WAIT_POLL_MS);
        if (moved()) return stopped();
        chosen = await page.choose(target.target, option, options);
        if (chosen.kind !== "closed" && chosen.kind !== "not-a-list") break;
      }
    }
    // i18n-exempt: each refusal is served to a crewmate model, not shown to a person
    switch (chosen.kind) {
      case "chosen":
        chose();
        return { kind: "chosen" };
      case "option":
        if (moved())
          return refuse(
            `${labelOf(target)} changed before the option was pressed, so nothing was picked. Read the page with ${browserCommand("snapshot")}.`,
          );
        return (await this.clickAt(browser, page, chosen.target, chose))
          ? { kind: "chosen" }
          : gone();
      case "no-match":
        return refuse(
          `${labelOf(target)} has no option ${quoted(option)}. Its options: ${optionsOf(browser, chosen.options)}.`,
        );
      case "ambiguous":
        return refuse(
          `${labelOf(target)} shows more than one option ${quoted(option)}, so none was picked. ${
            chosen.apart
              ? "Name the one list that holds yours by its own ref."
              : "Move to yours with press on the list's ref (ArrowDown, then Enter)."
          }`,
        );
      case "disabled":
        return refuse(`The option ${quoted(option)} in ${labelOf(target)} is turned off.`);
      case "covered":
        return refuse(
          `Something on the page covers the option ${quoted(option)} in ${labelOf(target)}. Read the page with ${browserCommand("snapshot")}.`,
        );
      default:
        return opened
          ? refuse(
              `Clicked ${labelOf(target)} to open it, and it shows no options to choose. Read the page with ${browserCommand("snapshot")}.`,
            )
          : { kind: "not-a-list" };
    }
  }

  /**
   * The crewmate's files for the page's request, each a regular file inside
   * its task's working copy, by its own path there: a link out of the
   * working copy, or a path outside it, is refused.
   */
  private async workingCopyFiles(
    taskId: string,
    files: readonly string[],
  ): Promise<{ paths: string[] } | { refusal: string }> {
    const root = this.core.options.workingCopy?.(taskId);
    if (!root) return { refusal: "This task has no working copy to attach a file from." };
    const top = await realpath(root).catch(() => undefined);
    if (!top) return { refusal: "This task's working copy is not there to attach a file from." };
    const paths: string[] = [];
    for (const file of files) {
      const outside = `${quoted(file)} is not in your working copy: this browser attaches only files from it.`;
      const real = await realpath(resolve(root, file)).catch(() => undefined);
      if (!real) return { refusal: `${quoted(file)} is not a file in your working copy.` };
      if (!real.startsWith(`${top}${sep}`)) return { refusal: outside };
      if (
        real
          .slice(top.length + 1)
          .split(sep)
          .includes(".git")
      )
        return { refusal: outside };
      const kind = await stat(real).catch(() => undefined);
      if (!kind?.isFile())
        return { refusal: `${quoted(file)} is not a file in your working copy.` };
      paths.push(real);
    }
    return { paths };
  }

  /**
   * Click a control at its place on the page, with no resize between
   * finding it and pressing it. `found` runs once it has a place, before
   * the press; false when it has none.
   */
  private clickAt(
    browser: Browser,
    page: HostBrowserEntry,
    target: number,
    found: () => void,
  ): Promise<boolean> {
    return this.core.steadily(browser, async () => {
      const box = await page.box(target);
      if (!box) return false;
      found();
      await page.click({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
      return true;
    });
  }

  /**
   * Replace what a field holds with `text`, or clear it with none. False when
   * a code editor did not read back as exactly that; an ordinary field shows
   * what it holds in the outline the answer reads next.
   */
  private async enter(page: HostBrowserEntry, target: number, text: string): Promise<boolean> {
    const editor = await page.replaceEditor(target, text);
    if (editor !== "not-an-editor") return editor === "replaced";
    await page.focus(target, { selectAll: true });
    if (text) await page.insertText(text);
    else await page.press("Backspace");
    return true;
  }

  /**
   * How many times to look for a same-document move. A link, Enter and a
   * submitted field look the longest; any other click looks too, so a move
   * that starts after the first moment is still the answer's page. Typing,
   * choosing and scrolling look once, and look further only if the address
   * or title has already changed.
   */
  private navPolls(input: BrowserActInput, entry?: RefEntry): number {
    if (
      (input.action === "click" && (entry?.role === "link" || entry?.role === "menuitem")) ||
      (input.action === "press" && input.key?.toLowerCase() === "enter") ||
      (input.action === "type" && input.submit === true)
    ) {
      return SOFT_NAV_POLLS;
    }
    // Any other click can open a page without a full load too, a little sooner.
    if (input.action === "click") return CLICK_NAV_POLLS;
    return 1;
  }

  /**
   * Wait for a same-document move to commit, then for the page to settle,
   * before the answer reads the address and the outline. A move that never
   * comes ends after its bound, so a click that only acts on this page does
   * not wait the whole bound.
   */
  private async awaitAction(
    page: HostBrowserPage,
    before: { url: string; title: string },
    input: BrowserActInput,
    entry: RefEntry | undefined,
  ): Promise<void> {
    const polls = this.navPolls(input, entry);
    const read = (fn: () => string): string => {
      try {
        return fn();
      } catch {
        // The page closed itself during the wait. The click already happened.
        return "";
      }
    };
    const sleep = (ms: number): Promise<void> => this.core.commands.sleep(ms);
    try {
      for (let poll = 0; poll < polls; poll += 1) {
        await sleep(poll === 0 && polls === 1 ? ACT_SETTLE_MS : WAIT_POLL_MS);
        const url = read(() => page.url());
        const title = read(() => page.title());
        // An empty address is a page that closed itself. The click already landed.
        if (url === "") return;
        if (url === before.url && title === before.title) continue;
        await page.settle();
        for (let quiet = 0; quiet < POST_NAV_POLLS; quiet += 1) await sleep(WAIT_POLL_MS);
        await page.settle();
        return;
      }
      await page.settle();
    } catch {
      // A page that closed itself has already been acted on.
    }
  }
}

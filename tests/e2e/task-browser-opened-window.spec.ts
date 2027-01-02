import { expect, test } from "@playwright/test";
import type { OpenedWindowStep } from "../fixtures/opened-window/entry";
import { answersTo as answersIn } from "../helpers/browserEntry";

/**
 * A window a page opens in the built-in engine (docs/task-browser.md, "A
 * second page"). Intent, INF-20197: "a page that opens a window goes on only
 * once that window has its page guard", in the window and in its frames, the
 * page's wait ends when the window closes or its guard cannot be put in, and
 * a page that did not wait gets no window.
 */

const answersTo = (steps: OpenedWindowStep[]) => answersIn("opened-window", steps);

const GUARDED_CALLS = {
  "passkey sign-in": "guard",
  "new passkey": "guard",
  "copy command": "guard",
  "clipboard read": "guard",
};
const GUARDED = { window: GUARDED_CALLS, frame: GUARDED_CALLS };

test("a page goes on once the window it opened has its page guard", async () => {
  const page = (name: string, script: string): OpenedWindowStep => ({
    name,
    script,
    reads: "page",
  });
  const opened = (name: string, script: string): OpenedWindowStep => ({
    name,
    script: `${script}; "went on"`,
    reads: "opened page",
  });
  const steps = [
    page("window.open", `reading(open(""))`),
    page("document.open with three values", `reading(document.open("", "_blank", ""))`),
    page("a window the opened window opens", `reading(open("").open(""))`),
    opened("a link", `link("/opened", "noopener")`),
    opened("a link that keeps its opener", `link("/opened", "opener")`),
    opened("a sent form", `send("/opened")`),
    opened("window.open on a page", `open("/opened")`),
    opened("a link to another site", `link(OTHER + "/opened", "noopener")`),
    opened("window.open on another site", `open(OTHER + "/opened")`),
    opened("window.open without an opener", `open("/opened", "", "noopener")`),
    opened("a named window", `link("/opened", "", "payment")`),
    opened("a named window on another site", `link(OTHER + "/opened", "", "payment"); stayBusy()`),
    opened(
      "a link to another site that keeps its opener",
      `link(OTHER + "/opened", "opener"); stayBusy()`,
    ),
    opened("a sent form to another site", `send(OTHER + "/opened"); stayBusy()`),
    opened(
      "a link to a page the site's service worker answers",
      `workerAnswers("/answered").then(() => link("/answered", "noopener"))`,
    ),
    opened(
      "window.open on a page the site's service worker answers",
      `workerAnswers("/answered").then(() => void open("/answered"))`,
    ),
    opened(
      "a link to a page the service worker of its opener's own site parts from it",
      `workerAnswers("/apart").then(() => { link("/apart", "opener"); stayBusy(); })`,
    ),
    opened(
      "a link to a page the site's service worker sends to another site",
      `workerAnswers("/moved").then(() => link("/moved", "noopener"))`,
    ),
    opened("a page with a frame from another site", `link("/framing", "noopener")`),
  ];
  expect(await answersTo(steps)).toEqual(
    Object.fromEntries(steps.map((step) => [step.name, GUARDED])),
  );
});

test("the address policy is asked about each page a new window goes to, once", async () => {
  const asked = (name: string, script: string): OpenedWindowStep => ({
    name,
    script,
    reads: "policy",
  });
  expect(
    await answersTo([
      asked("a link", `link("/opened", "noopener")`),
      asked(
        "a page the site's service worker answers",
        `workerAnswers("/answered").then(() => link("/answered", "noopener"))`,
      ),
      asked(
        "a page the site's service worker sends to another site",
        `workerAnswers("/moved").then(() => link("/moved", "noopener"))`,
      ),
    ]),
  ).toEqual({
    "a link": ["site/opened"],
    "a page the site's service worker answers": ["site/answered"],
    "a page the site's service worker sends to another site": ["site/moved", "other site/opened"],
  });
});

test("a page gets no window it did not wait for", async () => {
  const pictureInPicture = `"documentPictureInPicture" in window ? "offered" : "not offered"`;
  expect(
    await answersTo([
      {
        name: "window.open of a removed frame, then its own",
        script: `const ofFrame = fromRemovedFrame((view) => view.open);
          [reading(ofFrame.call(window, "", "named")), reading(open("", "named"))]`,
        reads: "page",
      },
      {
        name: "document.open of a removed frame",
        script: `const ofFrame = fromRemovedFrame((view) => view.Document.prototype.open);
          reading(ofFrame.call(document, "", "_blank", ""))`,
        reads: "page",
      },
      {
        name: "window.open again by name while the page waits",
        script: `open("", "named"); again`,
        asMade: `var again = reading(open("", "named"))`,
        reads: "page",
      },
      { name: "picture-in-picture", script: pictureInPicture, reads: "page" },
      {
        name: "picture-in-picture in the process of the site's service worker",
        script: pictureInPicture,
        reads: "page",
        inWorkerProcess: true,
      },
    ]),
  ).toEqual({
    "window.open of a removed frame, then its own": ["no window", GUARDED],
    "document.open of a removed frame": "no window",
    "window.open again by name while the page waits": "no window",
    "picture-in-picture": "not offered",
    "picture-in-picture in the process of the site's service worker": "not offered",
  });
});

test("a page goes on when the window it opened closes or cannot be prepared", async () => {
  const goesOn = `open(""); "went on"`;
  const another = `reading(open(""))`;
  expect(
    await answersTo([
      { name: "closes", script: goesOn, reads: "page", ending: "closes" },
      { name: "closes, then another", script: another, reads: "page", samePage: true },
      { name: "fails", script: goesOn, reads: "page", ending: "cannot be prepared" },
      { name: "fails, then another", script: another, reads: "page", samePage: true },
      { name: "its own debugger statement", script: `debugger; "went on"`, reads: "page" },
    ]),
  ).toEqual({
    closes: "went on",
    "closes, then another": GUARDED,
    fails: "went on",
    "fails, then another": GUARDED,
    "its own debugger statement": "went on",
  });
});

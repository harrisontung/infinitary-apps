import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  answerProblems,
  conversionsIn,
  LISTED_ANSWERS,
  PAGE_READS,
  treeConversions,
} from "../scripts/page-answers";

/**
 * A page's answer is never turned into values on a phone's main thread: "every time i enter the panels tab on my ios
 * app, in a few seconds the whole app would freeze for a split second". `pnpm check` runs the scan over the tree; each
 * case here puts back one shape the apps had, or the nearest one to it.
 */
describe("the page answer check", () => {
  const PANEL = "ios/Infinitary/InfinitaryApp/PanelWebView.swift";
  const CARD = "ios/Infinitary/InfinitaryApp/CardWebView.swift";
  const PAGE = "android/app/src/main/kotlin/com/getinfinitary/app/PanelPage.kt";
  const BODY = "android/app/src/main/kotlin/com/getinfinitary/app/CardBody.kt";
  const TEXT = '["json": try await session.panelAskText(channel, args)]';
  const tree = treeConversions(process.cwd());

  it("passes the apps as they are", () => {
    expect(answerProblems(tree, LISTED_ANSWERS)).toEqual([]);
  });

  it.each([
    [
      "a panel's answer as values",
      PANEL,
      TEXT,
      "try await session.panelAsk(channel, args).foundation",
    ],
    [
      "a card's answer as values",
      CARD,
      TEXT,
      "try await session.panelAsk(channel, args).foundation",
    ],
    ["the text parsed again", CARD, TEXT, "try JSONSerialization.jsonObject(with: text)"],
    [
      "an answer decoded on the main actor",
      PAGE_READS,
      "@concurrent private nonisolated static func value",
      "private static func value",
    ],
    [
      "Android's panel answer",
      PAGE,
      'answerRead(PhoneJson.obj("value" to session.panelAsk(channel, args)))',
      "answer(session.panelAsk(channel, args))",
    ],
    [
      "Android's card file",
      BODY,
      "answerRead(JsonPrimitive(assets.data(name)))",
      "answer(JsonPrimitive(assets.data(name)))",
    ],
    ["Android's write on the UI thread", BODY, "= withContext(Dispatchers.Default) {", "= run {"],
  ])("refuses %s", (_what, path, now, fault) => {
    const text = readFileSync(path, "utf8");
    expect(text).toContain(now);
    const found = [
      ...tree.filter((conversion) => conversion.path !== path),
      ...conversionsIn(path, text.replace(now, fault)),
    ];
    const problems = answerProblems(found, LISTED_ANSWERS);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join("\n")).toContain(path);
  });

  it("refuses a listing with no reason and one whose conversion is gone", () => {
    const listed = [
      { path: PANEL, code: "answer.foundation", why: " " },
      { path: PANEL, code: "gone.foundation", why: "small" },
    ];
    const found = tree.filter(({ path, code }) => path === PANEL && code === "answer.foundation");
    expect(answerProblems(found, listed)).toEqual([
      `scripts/page-answers.ts: LISTED_ANSWERS holds answer.foundation in ${PANEL} with no reason`,
      `scripts/page-answers.ts: LISTED_ANSWERS holds gone.foundation in ${PANEL}, which is no longer there; remove the entry`,
    ]);
  });
});

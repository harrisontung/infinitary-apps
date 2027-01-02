import { createHash } from "node:crypto";
import { WIRE_VERSION } from "@shared/ownChrome/wire";
import { describe, expect, it } from "vitest";
import { pickerGuard } from "../main/host/pageGuard";
import { THE_TITLE } from "../main/host/pageScripts";
import { heard, passes, SPOKEN, written } from "./fence";

/**
 * What the extension in the person's own Chrome lets through
 * (docs/task-browser.md, "The person's own Chrome"). That every command the
 * app needs is listed is `ownChrome.integration.test.ts`, in a real Chrome.
 */

const NAME = `b${"0".repeat(32)}`;
const KEY = "00000000-0000-4000-8000-000000000000";
const TITLE = { script: "title", given: [] };
const GUARD = { script: "sealedGuard", given: [NAME, NAME, KEY] };

describe("a command for a page in the person's own Chrome", () => {
  it.each([
    ["Network.getCookies", {}],
    ["Network.getAllCookies", {}],
    ["Storage.getCookies", {}],
    ["Network.setCookie", { name: "a", value: "b" }],
    ["DOMStorage.getDOMStorageItems", { storageId: {} }],
    ["IndexedDB.requestData", {}],
    ["Network.getResponseBody", { requestId: "1" }],
    ["Target.attachToTarget", { targetId: "1" }],
    ["Target.createTarget", { url: "https://a.example/" }],
    ["Browser.close", {}],
    ["Page.setDownloadBehavior", { behavior: "allow" }],
    ["DOM.setFileInputFiles", { files: ["/etc/passwd"] }],
    ["Fetch.fulfillRequest", { requestId: "1", responseCode: 200 }],
    ["constructor", {}],
  ])("is refused when its method is not listed: %s", (method, params) => {
    expect(passes(method, params)).toBe(false);
  });

  it.each([
    ["a script of its own", "Runtime.evaluate", { expression: "document.cookie" }],
    ["the text of its own script", "Runtime.evaluate", { expression: THE_TITLE }],
    ["a script it lacks", "Runtime.evaluate", { expression: { script: "cookies", given: [] } }],
    [
      "a name every object has",
      "Runtime.evaluate",
      { expression: { script: "constructor", given: [] } },
    ],
    [
      "a script given more than it takes",
      "Runtime.evaluate",
      { expression: { script: "title", given: ["document.cookie"] } },
    ],
    [
      "a script given less than it takes",
      "Runtime.evaluate",
      { expression: { script: "scrollTo", given: [1] } },
    ],
    ["a script with its text", "Runtime.evaluate", { expression: { ...TITLE, text: "1" } }],
    [
      "words in a number's place",
      "Runtime.evaluate",
      { expression: { script: "scrollTo", given: [1, "alert(1)"] } },
    ],
    [
      "words among site names",
      "Runtime.evaluate",
      { expression: { script: "sockets", given: [["a.example", '")(alert(1))']] } },
    ],
    [
      "words in a flag's place",
      "Page.addScriptToEvaluateOnNewDocument",
      { source: { script: "hold", given: [NAME, KEY, "alert(1)"] } },
    ],
    [
      "words in a direction's place",
      "Runtime.evaluate",
      { expression: { script: "canStillScroll", given: ["left", 1, 1, 1] } },
    ],
    ["a script that stands elsewhere", "Runtime.evaluate", { expression: GUARD }],
    [
      "a read with a field that hides it",
      "Runtime.evaluate",
      { expression: TITLE, includeCommandLineAPI: true },
    ],
    [
      "a function of its own",
      "Runtime.callFunctionOn",
      { functionDeclaration: "function(){return localStorage}" },
    ],
    [
      "a document script of its own",
      "Page.addScriptToEvaluateOnNewDocument",
      { source: "fetch('/')" },
    ],
    [
      "a guard with words in a name's place",
      "Page.addScriptToEvaluateOnNewDocument",
      { source: { script: "sealedGuard", given: ['x");alert(1);("', NAME, KEY] } },
    ],
    [
      "another address for a request",
      "Fetch.continueRequest",
      { requestId: "1", url: "https://b.example/" },
    ],
    ["a body for a request", "Fetch.continueRequest", { requestId: "1", postData: "eA==" }],
    [
      "a name and password for a site",
      "Fetch.continueWithAuth",
      {
        requestId: "1",
        authChallengeResponse: { response: "ProvideCredentials", username: "a", password: "b" },
      },
    ],
    ["a page of Chrome's own", "Page.navigate", { url: "chrome://settings" }],
    ["a file", "Page.navigate", { url: "file:///etc/passwd" }],
    ["a script as an address", "Page.navigate", { url: "javascript:document.cookie" }],
    ["a service worker let back in", "Network.setBypassServiceWorker", { bypass: false }],
  ])("is refused when it carries %s", (_what, method, params) => {
    expect(passes(method, params)).toBe(false);
  });

  it("passes when its method and every field are listed", () => {
    expect(passes("Runtime.evaluate", { expression: TITLE, returnByValue: true })).toBe(true);
    expect(passes("Page.addScriptToEvaluateOnNewDocument", { source: GUARD })).toBe(true);
    expect(passes("Page.navigate", { url: "https://a.example/" })).toBe(true);
    expect(passes("Fetch.continueRequest", { requestId: "1" })).toBe(true);
  });
});

it("runs its own text of a script the app names", () => {
  expect(written({ expression: TITLE, returnByValue: true })).toEqual({
    expression: THE_TITLE,
    returnByValue: true,
  });
  expect(written({ source: GUARD })).toEqual({
    source: pickerGuard(NAME, NAME, KEY, false, true),
  });
});

/**
 * An app and an extension that say one number go on together, whatever their
 * ages. A new mark here is a change of what they say: raise `WIRE_VERSION`
 * with it once an extension is in Chrome's store.
 */
it("says another number once the commands between the two ends change", () => {
  const mark = createHash("sha256").update(JSON.stringify(SPOKEN)).digest("hex").slice(0, 16);
  expect({ version: WIRE_VERSION, mark }).toEqual({ version: 1, mark: "94240d46a1fe28b7" });
});

it("tells the app of no cookie, sign-in or sent form, at any depth of a request or an answer", () => {
  const SECRET = "the-secret";
  const request = {
    url: "https://a.example/",
    headers: { Cookie: SECRET, Authorization: SECRET, Accept: "text/html" },
    postData: SECRET,
    postDataEntries: [{ bytes: SECRET }],
  };
  const told = [
    heard("Fetch.requestPaused", {
      requestId: "1",
      request,
      responseHeaders: [
        { name: "Set-Cookie", value: SECRET },
        { name: "content-type", value: "text/html" },
      ],
    }),
    heard("Network.requestWillBeSent", {
      request,
      redirectResponse: {
        headers: { "set-cookie": SECRET },
        requestHeaders: { cookie: SECRET },
        headersText: SECRET,
        requestHeadersText: SECRET,
      },
    }),
    heard("Network.responseReceived", { response: { headers: { "SET-COOKIE": SECRET } } }),
  ];
  expect(JSON.stringify(told)).not.toContain(SECRET);
  expect(told[0]).toMatchObject({
    request: { headers: { Accept: "text/html" } },
    responseHeaders: [{ name: "content-type", value: "text/html" }],
  });
  for (const method of [
    "Network.requestWillBeSentExtraInfo",
    "Network.responseReceivedExtraInfo",
    "Network.webSocketFrameReceived",
  ])
    expect(heard(method, { headers: { cookie: SECRET } })).toBeUndefined();
});

import { ANSWER_SEALED } from "@shared/ownChrome/wire";
import {
  readNamedScript,
  SCRIPT_FIELDS,
  SCRIPTS_SPOKEN,
  type ScriptField,
} from "../main/host/namedScripts";

/**
 * What the extension passes between the app and a tab it opened
 * (docs/task-browser.md, "The person's own Chrome"): a fixed list of page
 * methods, each with the only fields it may carry, and no script but its own,
 * by name (`src/main/host/namedScripts.ts`). Chrome itself would
 * answer a cookie read, run any script and answer a request with any page,
 * so none of those is on the list. What the app may open and read is the
 * app's own rule; this is only what its words can reach.
 */

type Params = Readonly<Record<string, unknown>>;
type Check = ((params: Params) => boolean) & { fields?: readonly string[] };

/** The fields a method may carry, and no other. */
const only = (...fields: string[]): Check =>
  Object.assign((params: Params) => Object.keys(params).every((name) => fields.includes(name)), {
    fields,
  });

const both = (fields: Check, ...checks: Check[]): Check =>
  Object.assign((params: Params) => [fields, ...checks].every((check) => check(params)), {
    fields: fields.fields,
  });

/** One of this copy's own scripts, by name, in the field that carries it. */
const names =
  (field: ScriptField): Check =>
  (params) =>
    readNamedScript(field, params[field]) !== undefined;

/** An address a page may be sent to: a website's, or the blank page. Never a script's, a file's or Chrome's own. */
function isPageAddress(value: unknown): boolean {
  if (value === "about:blank") return true;
  if (typeof value !== "string") return false;
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

/** Arguments a listed function takes: plain values, never another object of the page's. */
const plainArguments: Check = ({ arguments: given }) =>
  given === undefined ||
  (Array.isArray(given) &&
    given.every((each) => Object.keys(each as object).every((name) => name === "value")));

const METHODS: Readonly<Record<string, Check>> = {
  "Accessibility.getFullAXTree": only("depth", "frameId"),
  "DOM.describeNode": only("nodeId", "backendNodeId", "objectId", "depth", "pierce"),
  "DOM.enable": only(),
  "DOM.focus": only("backendNodeId"),
  "DOM.getBoxModel": only("backendNodeId"),
  "DOM.getContentQuads": only("backendNodeId"),
  "DOM.getDocument": only("depth"),
  "DOM.getFrameOwner": only("frameId"),
  "DOM.getNodeForLocation": only("x", "y", "includeUserAgentShadowDOM", "ignorePointerEventsNone"),
  "DOM.resolveNode": only("backendNodeId", "objectGroup"),
  "DOM.scrollIntoViewIfNeeded": only("backendNodeId", "rect"),
  "DOMSnapshot.captureSnapshot": only("computedStyles", "includeDOMRects", "includePaintOrder"),
  "Emulation.setDeviceMetricsOverride": only(
    "width",
    "height",
    "deviceScaleFactor",
    "mobile",
    "screenWidth",
    "screenHeight",
    "dontSetVisibleSize",
  ),
  "Emulation.setFocusEmulationEnabled": only("enabled"),
  // A site's sign-in box is refused and a network's own goes to the person: no name or password is ever passed.
  "Fetch.continueWithAuth": both(only("requestId", "authChallengeResponse"), (params) => {
    const answer = (params.authChallengeResponse ?? {}) as Params;
    return only("response")(answer) && ["CancelAuth", "Default"].includes(String(answer.response));
  }),
  // Never another address, method or body than the page's own.
  "Fetch.continueRequest": only("requestId", "headers"),
  "Fetch.enable": only("patterns", "handleAuthRequests"),
  "Fetch.failRequest": only("requestId", "errorReason"),
  "Fetch.getResponseBody": only("requestId"),
  [ANSWER_SEALED]: only("requestId", "returned"),
  "Input.dispatchKeyEvent": only(
    "type",
    "key",
    "code",
    "windowsVirtualKeyCode",
    "modifiers",
    "text",
    "unmodifiedText",
    "commands",
  ),
  "Input.dispatchMouseEvent": only(
    "type",
    "x",
    "y",
    "button",
    "buttons",
    "clickCount",
    "modifiers",
    "deltaX",
    "deltaY",
  ),
  "Input.insertText": only("text"),
  "Inspector.enable": only(),
  "Log.enable": only(),
  "Network.enable": only("maxPostDataSize", "maxTotalBufferSize", "maxResourceBufferSize"),
  "Network.setBypassServiceWorker": both(only("bypass"), ({ bypass }) => bypass === true),
  "Overlay.enable": only(),
  "Page.addScriptToEvaluateOnNewDocument": both(only("source", "runImmediately"), names("source")),
  "Page.captureScreenshot": only("format", "quality", "clip", "captureBeyondViewport"),
  "Page.enable": only(),
  "Page.getFrameTree": only(),
  "Page.getLayoutMetrics": only(),
  "Page.getNavigationHistory": only(),
  "Page.handleJavaScriptDialog": only("accept", "promptText"),
  "Page.navigate": both(only("url"), ({ url }) => isPageAddress(url)),
  "Page.navigateToHistoryEntry": only("entryId"),
  "Page.reload": only(),
  "Page.removeScriptToEvaluateOnNewDocument": only("identifier"),
  "Page.screencastFrameAck": only("sessionId"),
  "Page.setInterceptFileChooserDialog": only("enabled"),
  "Page.setPrerenderingAllowed": both(only("isAllowed"), ({ isAllowed }) => isAllowed === false),
  "Page.startScreencast": only("format", "quality", "maxWidth", "maxHeight"),
  "Page.stopLoading": only(),
  "Page.stopScreencast": only(),
  "Runtime.addBinding": both(only("name"), ({ name }) => /^b[0-9a-f]{32}$/.test(String(name))),
  "Runtime.awaitPromise": only("promiseObjectId", "returnByValue"),
  "Runtime.callFunctionOn": both(
    only(
      "objectId",
      "functionDeclaration",
      "arguments",
      "returnByValue",
      "awaitPromise",
      "objectGroup",
    ),
    names("functionDeclaration"),
    plainArguments,
  ),
  "Runtime.enable": only(),
  "Runtime.evaluate": both(
    only("expression", "contextId", "returnByValue", "awaitPromise", "objectGroup"),
    names("expression"),
  ),
  "Runtime.releaseObjectGroup": only("objectGroup"),
  "Runtime.runIfWaitingForDebugger": only(),
  "Target.setAutoAttach": only("autoAttach", "waitForDebuggerOnStart", "flatten"),
};

/** Whether a command may go to a tab: its method is listed and carries nothing else. */
export function passes(method: string, params: Params): boolean {
  const check = Object.hasOwn(METHODS, method) ? METHODS[method] : undefined;
  return check?.(params) === true;
}

/** A passed command's fields as Chrome takes them, its script written from this copy. */
export function written(params: Record<string, unknown>): Record<string, unknown> {
  for (const field of SCRIPT_FIELDS) {
    const script = readNamedScript(field, params[field]);
    if (script) return { ...params, [field]: String(script) };
  }
  return params;
}

/** The events a tab's page sends on to the app: what the page commands read, and no other. */
const EVENTS: ReadonlySet<string> = new Set([
  "Fetch.authRequired",
  "Fetch.requestPaused",
  "Inspector.targetCrashed",
  "Log.entryAdded",
  "Network.loadingFailed",
  "Network.loadingFinished",
  "Network.requestWillBeSent",
  "Network.responseReceived",
  "Page.domContentEventFired",
  "Page.fileChooserOpened",
  "Page.frameAttached",
  "Page.frameDetached",
  "Page.frameNavigated",
  "Page.frameStartedLoading",
  "Page.frameStartedNavigating",
  "Page.frameStoppedLoading",
  "Page.javascriptDialogClosed",
  "Page.javascriptDialogOpening",
  "Page.loadEventFired",
  "Page.navigatedWithinDocument",
  "Page.screencastFrame",
  "Page.windowOpen",
  "Runtime.bindingCalled",
  "Runtime.consoleAPICalled",
  "Runtime.exceptionThrown",
  "Runtime.executionContextDestroyed",
  "Runtime.executionContextsCleared",
  "Target.attachedToTarget",
  "Target.detachedFromTarget",
]);

/** What the two ends must agree on, which `WIRE_VERSION` stands for (`@shared/ownChrome/wire.ts`). */
export const SPOKEN = {
  methods: Object.entries(METHODS).map(([method, { fields }]) => [method, fields]),
  events: [...EVENTS],
  scripts: SCRIPTS_SPOKEN,
};

/** Headers that carry a sign-in, and never leave the browser. */
const SIGN_IN_HEADERS: ReadonlySet<string> = new Set([
  "authorization",
  "cookie",
  "cookie2",
  "proxy-authorization",
  "set-cookie",
  "set-cookie2",
]);

export const isSignInHeader = (name: string): boolean => SIGN_IN_HEADERS.has(name.toLowerCase());

/** Fields that carry headers as text, or a sent form's body. */
const DROPPED: ReadonlySet<string> = new Set([
  "headersText",
  "requestHeadersText",
  "postData",
  "postDataEntries",
]);

/** An event's fields with every sign-in header and sent body left out, at any depth of a request or an answer. */
function bare(value: unknown, field = ""): unknown {
  if (Array.isArray(value)) {
    return value
      .filter((each) => !(/headers$/i.test(field) && isSignInHeader(String(each?.name ?? ""))))
      .map((each) => bare(each));
  }
  if (value === null || typeof value !== "object") return value;
  const headers = /headers$/i.test(field);
  return Object.fromEntries(
    Object.entries(value)
      .filter(([name]) => !DROPPED.has(name) && !(headers && isSignInHeader(name)))
      .map(([name, each]) => [name, bare(each, name)]),
  );
}

/** An event as the app hears it, or nothing for one it never does. */
export function heard(
  method: string,
  params: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (!EVENTS.has(method)) return undefined;
  // Only these carry headers or a body; a picture or a log goes on as it came.
  if (!/^(?:Fetch|Network)\./.test(method)) return params;
  return bare(params) as Record<string, unknown>;
}

import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { buildChromeExtension } from "../../scripts/build-chrome-extension";
import { hostEnv } from "../../src/core/hostEnv";
import { EXTENSION_ID } from "../../src/shared/ownChrome/wire";
import { chromiumTempEnv } from "../helpers/browserChromiumTemp";
import { scratchDir } from "../helpers/scratchDirs";

/**
 * The person beside the app in a journey through their own Chrome
 * (docs/testing/own-chrome.md): Chrome for Testing in a throwaway home, with
 * the extension built from this source in every profile it opens, and the
 * websites it reaches. Nobody's own Chrome is touched, so the program is named by
 * `INFINITARY_TEST_OWN_CHROME`, and the journey holds no test without it.
 */
export const PERSONS_CHROME = process.env.INFINITARY_TEST_OWN_CHROME;

/** Whether its windows are drawn: Chrome opens a second profile only then. */
export const DRAWN = process.env.INFINITARY_TEST_OWN_CHROME_WINDOW === "1";

const WINDOWS = process.platform === "win32";

/** Where Chrome keeps its profiles in a home, by system. */
const PROFILES = {
  darwin: "Library/Application Support/Google/Chrome",
  win32: "Google/Chrome/User Data",
} as Partial<Record<NodeJS.Platform, string>>;

type Target = { targetId: string; type: string; url: string; browserContextId?: string };

/** Every website there is, on this computer: each page names its site and says whether it was sent a cookie. */
async function websites() {
  const dir = scratchDir("own-chrome-sites-");
  execFileSync(
    "openssl",
    "req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 2 -subj"
      .split(" ")
      .concat("/CN=news.example"),
    { cwd: dir, stdio: "pipe", env: { ...hostEnv(), MSYS_NO_PATHCONV: "1" } },
  );
  const asked: string[] = [];
  const server = createServer(
    { key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) },
    ({ headers, url }, response) => {
      asked.push(`${headers.host}${url}`);
      response.writeHead(200, { "content-type": "text/html", "set-cookie": "who=sam; Path=/" });
      response.end(
        `<!doctype html><title>${headers.host}</title><h1>${headers.host}${url}</h1><p>${headers.cookie ? "Signed in as sam" : "Not signed in"}</p>`,
      );
    },
  );
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    port: (server.address() as AddressInfo).port,
    reached: (page: string) => asked.includes(page),
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

export async function personsOwnChrome() {
  const program = PERSONS_CHROME ?? "";
  const sites = await websites();
  const home = scratchDir("own-chrome-home-");
  const extension = join(home, "extension");
  await buildChromeExtension(extension);
  const profiles = join(home, PROFILES[process.platform] ?? ".config/google-chrome");
  mkdirSync(profiles, { recursive: true });
  const words = [
    `--user-data-dir=${profiles}`,
    `--load-extension=${extension}`,
    "--remote-debugging-port=0",
    "--no-first-run",
    "--no-default-browser-check",
    "--use-mock-keychain",
    "--password-store=basic",
    "--disable-search-engine-choice-screen",
    "--no-proxy-server",
    "--disable-features=LocalNetworkAccessChecks",
    `--host-resolver-rules=MAP * 127.0.0.1:${sites.port}, EXCLUDE 127.0.0.1`,
    "--ignore-certificate-errors",
    ...(process.platform === "linux" ? ["--no-sandbox"] : []),
    ...(DRAWN ? [] : ["--headless=new"]),
  ];
  // What the app starts for the person's Chrome: that one, with the words above. Windows
  // starts no script this way, so there the app's own start opens nothing.
  const starts = WINDOWS
    ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "where.exe")
    : join(home, "chrome");
  const started = join(home, "started.txt");
  if (!WINDOWS) {
    // e2e-fixture: input -- the person's Chrome as the app starts it
    writeFileSync(
      starts,
      `#!/bin/sh\necho "started $@" >> "${started}"\nexec "${program}" ${words.map((word) => `"${word}"`).join(" ")} "$@"\n`,
    );
    // e2e-fixture: input -- the same program, made one the app can start
    chmodSync(starts, 0o755);
  }
  // Playwright's own connection to a running browser leaves its trace folder behind, so the
  // person's side speaks to Chrome's debugging port itself.
  const port = join(profiles, "DevToolsActivePort");
  const address = async (): Promise<string> => {
    await expect.poll(() => existsSync(port), { timeout: 20_000 }).toBe(true);
    const [at, path] = readFileSync(port, "utf8").split("\n");
    return `ws://127.0.0.1:${at}${path}`;
  };
  type Send = <T>(method: string, params?: object, sessionId?: string) => Promise<T>;
  const speak = async <T>(run: (send: Send) => Promise<T>): Promise<T> => {
    const socket = new WebSocket(await address());
    await new Promise<void>((done, failed) => {
      socket.onopen = () => done();
      socket.onerror = () => failed(new Error("Chrome's debugging port did not open"));
    });
    const waits = new Map<number, (answer: { result?: unknown; error?: unknown }) => void>();
    socket.onmessage = ({ data }) => {
      const answer = JSON.parse(String(data));
      waits.get(answer.id)?.(answer);
    };
    let id = 0;
    const send: Send = (method, params = {}, sessionId) =>
      new Promise((done, failed) => {
        id += 1;
        waits.set(id, ({ result, error }) =>
          error ? failed(new Error(`${method}: ${JSON.stringify(error)}`)) : done(result as never),
        );
        socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      });
    try {
      return await run(send);
    } finally {
      socket.close();
    }
  };
  const target = async (send: Send, is: (one: Target) => boolean): Promise<Target> => {
    const { targetInfos } = await send<{ targetInfos: Target[] }>("Target.getTargets");
    const found = targetInfos.find(is);
    if (!found) throw new Error(`Chrome has no such page: ${JSON.stringify(targetInfos)}`);
    return found;
  };
  const attach = async (send: Send, is: (one: Target) => boolean): Promise<string> => {
    const { targetId } = await target(send, is);
    const { sessionId } = await send<{ sessionId: string }>("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    return sessionId;
  };
  /** Runs in the extension's own worker, which holds Chrome's tabs and groups; `tabId` is the page's. */
  const inExtension = <T>(url: string, script: string): Promise<T> =>
    speak(async (send) => {
      const session = await attach(
        send,
        (one) => one.type === "service_worker" && one.url.includes(`//${EXTENSION_ID}/`),
      );
      const expression = `(async () => {
        const { tabId } = (await chrome.debugger.getTargets()).find(({ url }) => url === ${JSON.stringify(url)}) ?? {};
        ${script}
      })()`;
      const { result, exceptionDetails } = await send<{
        result: { value: T };
        exceptionDetails?: unknown;
      }>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, session);
      if (exceptionDetails) throw new Error(JSON.stringify(exceptionDetails));
      return result.value;
    });
  return {
    env: { INFINITARY_OWN_CHROME_PROGRAM: starts, INFINITARY_OWN_CHROME_HOME: home },
    reached: sites.reached,
    /** How often the app started Chrome, or gave it an address. */
    starts: () =>
      existsSync(started) ? readFileSync(started, "utf8").trim().split("\n").length : 0,
    /** Start it, or open another of its profiles. */
    open: async (profile?: string) => {
      spawn(program, [...words, ...(profile ? [`--profile-directory=${profile}`] : [])], {
        env: chromiumTempEnv(),
        stdio: "ignore",
        detached: true,
      }).unref();
      await address();
    },
    /** Go on to another page in a tab, as its person does. */
    browse: (from: string, to: string) =>
      speak(async (send) => {
        const session = await attach(send, ({ url }) => url === from);
        await send("Page.navigate", { url: to }, session);
      }),
    /** The Chrome profile an open page is in. */
    profileOf: (page: string) =>
      speak(async (send) => (await target(send, ({ url }) => url === page)).browserContextId),
    /** What the extension's button says on a page's tab, or that it does nothing there. */
    button: (url: string) =>
      inExtension<string>(
        url,
        `return tabId && (await chrome.action.isEnabled(tabId)) ? chrome.action.getTitle({ tabId }) : "off";`,
      ),
    /** Close the whole tab group a page is in, as Chrome's own menu does; answers how many tabs went. */
    closeGroup: (url: string) =>
      inExtension<number>(
        url,
        `const { groupId } = await chrome.tabs.get(tabId);
        const group = (await chrome.tabs.query({ groupId })).map(({ id }) => id);
        await chrome.tabs.remove(group);
        return group.length;`,
      ),
    quit: async () => {
      if (!existsSync(port)) return;
      const open = (await address())
        .replace("ws:", "http:")
        .replace(/\/devtools.*/, "/json/version");
      await speak((send) => send("Browser.close"));
      await expect
        .poll(
          () =>
            fetch(open).then(
              () => true,
              () => false,
            ),
          { timeout: 20_000 },
        )
        .toBe(false);
      // e2e-fixture: mutation -- Chrome leaves the last run's port behind, which the next writes again
      rmSync(port, { force: true });
    },
    close: sites.close,
  };
}

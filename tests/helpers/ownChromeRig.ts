import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect, createServer, type Socket } from "node:net";
import { dirname, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { afterEach } from "vitest";
import { buildChromeExtension } from "../../scripts/build-chrome-extension";
import type { HostOwnChromeGap, HostOwnChromeOpen } from "../../src/core/host";
import { hostEnv } from "../../src/core/hostEnv";
import { type CdpListener, CdpPipe } from "../../src/main/host/chrome/cdpPipe";
import { nativeFrame, nativeFrames } from "../../src/main/host/ownChrome/nativeFrames";
import { createOwnChrome, type OwnChromeEngine } from "../../src/main/host/ownChrome/ownChrome";
import { personsChrome } from "../../src/main/host/ownChrome/personsChrome";
import {
  listening,
  type RelayRegistration,
  register,
} from "../../src/main/host/ownChrome/registration";
import { type Identity, identityOf, newIdentityKeys } from "../../src/shared/ownChrome/channel";
import { EXTENSION_ID } from "../../src/shared/ownChrome/wire";
import { chromiumTempEnv } from "./browserChromiumTemp";
import { NO_CLIPBOARD, opening } from "./chromeEngineSite";
import { scratchDir } from "./scratchDirs";

/**
 * A person's own Chrome for the suites that drive it (src/main/host/
 * ownChrome/*.integration.test.ts): Chrome for Testing in a throwaway profile with
 * Infinitary's extension loaded from this source, the relay registered for
 * that profile alone, and the app's end of it. Branded Chrome loads no
 * unpacked extension, and nobody's own Chrome is ever touched, so the program
 * is named by `INFINITARY_TEST_OWN_CHROME` and the suites skip without it.
 */
export const ownChromeProgram = process.env.INFINITARY_TEST_OWN_CHROME;

/** A person's window on a screen, where the computer has one; none is drawn without it. */
export const ON_SCREEN = process.env.INFINITARY_TEST_OWN_CHROME_WINDOW === "1";

/**
 * The built app's folder, whose own `chrome-relay` Chrome then starts; without
 * it the same relay runs in this run's Node.
 */
const APP = process.env.INFINITARY_TEST_OWN_CHROME_APP;

const RELAY = new URL("../../src/main/host/ownChrome/chromeRelay.ts", import.meta.url);

let extension: Promise<string> | undefined;
/** One build for a file's cases. */
export function builtExtension(): Promise<string> {
  extension ??= (async () => {
    const out = scratchDir("own-chrome-extension-");
    await buildChromeExtension(out);
    return out;
  })();
  return extension;
}

export type OwnChromeRig = {
  app: OwnChromeEngine;
  /** Where a download that got past the task would land, in place of this computer's own folder. */
  downloads: string;
  /** Where the relay finds the app, for a case that stands in for it. */
  socket: string;
  identity: () => Promise<Identity>;
  /** Start the person's Chrome, with no extension or one built elsewhere where a case says so; answers once the app says `gap` of it, which for none is that the extension reached it. */
  startChrome: (options?: {
    extension?: boolean | string;
    gap?: HostOwnChromeGap;
  }) => Promise<void>;
  /** Open another profile of that same Chrome, which has the extension too, as its person would from Chrome's own menu; Chrome does so only where it draws windows. */
  openProfile: (name: string) => Promise<void>;
  /** Have the extension look for the app now, as it does every half minute. */
  lookAgain: () => Promise<void>;
  /** Quit it, as its person would. */
  quitChrome: () => Promise<void>;
  /** The person's side: what Chrome's own debugging port sees, for a case to act as its person. */
  person: () => Promise<PersonsChrome>;
  registration: RelayRegistration;
  log: string[];
};

/** Chrome as its person and the whole of it sees it, over its own pipe. */
export type PersonsChrome = {
  send: <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    session?: string,
  ) => Promise<T>;
  /** Hear every event Chrome sends a session its person's side attached. */
  on: (listener: CdpListener) => void;
  /** Every tab's address and title, a task's and the person's. */
  tabs: () => Promise<
    { targetId: string; url: string; title: string; browserContextId?: string }[]
  >;
  /** Run a script in the extension's own worker, which holds Chrome's tab and group lists. */
  inExtension: <T>(script: string) => Promise<T>;
};

const running: (() => Promise<void>)[] = [];

export function ownChromeRigs(): void {
  afterEach(async () => {
    for (const stop of running.splice(0).reverse()) await stop();
  });
}

export async function ownChromeRig(
  options: {
    trusts?: (key: string) => boolean;
    uses?: (key: string) => boolean;
    /** The port of `ownChromeSite`, which every name under `.example` leads to, its certificate taken. */
    site?: number;
    /** A program in the relay's place: what goes on, for each message an end sends. */
    between?: (from: "app" | "extension", message: unknown) => unknown[];
  } = {},
): Promise<OwnChromeRig> {
  const program = ownChromeProgram;
  if (!program) throw new Error("no Chrome for Testing to drive");
  const folder = scratchDir("own-chrome-");
  // Where a person's own is, in a home of this run's.
  const own = personsChrome({
    platform: process.platform,
    home: folder,
    env: { ...hostEnv(), LOCALAPPDATA: folder, CHROME_CONFIG_HOME: "", XDG_CONFIG_HOME: "" },
  });
  const profile =
    process.platform === "win32"
      ? join(folder, "Google", "Chrome", "User Data")
      : dirname(own.manifests);
  const downloads = join(folder, "downloads");
  mkdirSync(downloads);
  mkdirSync(join(profile, "Default"), { recursive: true });
  writeFileSync(
    join(profile, "Default", "Preferences"),
    JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false } }),
  );
  const windows = process.platform === "win32";
  const keys = await newIdentityKeys(false);
  const log: string[] = [];
  // A socket's path is at most 104 bytes on a Mac, which a run's own folder is already near.
  const short = windows ? undefined : mkdtempSync("/tmp/inf-own-chrome-");
  if (short) running.push(async () => rmSync(short, { recursive: true, force: true }));
  const socket = short
    ? join(short, "relay")
    : `\\\\.\\pipe\\infinitary-own-chrome-test-${process.pid}-${Date.now()}`;
  let child: ChildProcess | undefined;
  const app = createOwnChrome({
    socket,
    platform: process.platform,
    identity: () => identityOf(keys),
    trusts: options.trusts ?? (() => true),
    ...(options.uses ? { uses: options.uses } : {}),
    chromeRuns: own.runs,
    clipboard: NO_CLIPBOARD,
    claims: () => false,
    log: (line) => log.push(line),
  });
  // What the app's own `chrome-relay` runs, in this run's Node.
  const relay = join(folder, "relay.mjs");
  writeFileSync(
    relay,
    `import { chromeRelay } from ${JSON.stringify(RELAY.href)};
await chromeRelay(process.argv[2], {
  input: process.stdin,
  output: process.stdout,
  lineEnded: false,
});
process.exit(0);
`,
  );
  const wayIn = options.between ? `${socket}-between` : socket;
  const registration: RelayRegistration = {
    platform: process.platform,
    folder: join(folder, "relay"),
    manifests: own.manifests,
    ...(APP
      ? {
          program: createRequire(import.meta.url)("electron") as string,
          words: [
            // A runner gives Electron's sandbox no namespace of its own.
            ...(process.platform === "linux" ? ["--no-sandbox"] : []),
            APP,
            "chrome-relay",
            wayIn,
          ],
        }
      : { program: process.execPath, words: [relay, wayIn] }),
    // Where Chrome on Windows looks for this person's relays, as the app itself sets it: the
    // checks' own machine, never a person's.
    ...(own.setKey ? { setKey: own.setKey } : {}),
  };
  mkdirSync(profile, { recursive: true });
  await register(registration);
  await app.listen();
  const { between } = options;
  if (between) {
    const middle = createServer((chromes) => {
      const apps = connect(socket);
      const carry = (from: "app" | "extension", source: Socket, to: Socket): void => {
        const read = nativeFrames();
        source.on("data", (piece: Buffer) => {
          for (const message of read(piece))
            for (const each of between(from, message)) to.write(nativeFrame(each));
        });
        source.on("close", () => to.destroy());
        source.on("error", () => undefined);
      };
      carry("extension", chromes, apps);
      carry("app", apps, chromes);
    });
    await new Promise<void>((done) => middle.listen(`${socket}-between`, done));
    running.push(async () => void middle.close());
  }
  await listening(registration, true);
  running.push(() => app.close());
  if (windows) running.push(async () => registration.setKey?.(undefined));

  let person: PersonsChrome | undefined;
  const quit = async (): Promise<void> => {
    const ending = child;
    if (!ending) return;
    child = undefined;
    const gone = new Promise((done) => ending.once("exit", done));
    await person?.send("Browser.close").catch(() => undefined);
    person = undefined;
    const late = setTimeout(() => ending.kill("SIGKILL"), 5_000);
    if (ending.exitCode === null && ending.signalCode === null) await gone;
    clearTimeout(late);
  };
  running.push(quit);
  const rig: OwnChromeRig = {
    app,
    downloads,
    socket,
    identity: () => identityOf(keys),
    lookAgain: async () => {
      await person?.inExtension('chrome.alarms.create("now", { when: Date.now() })');
    },
    registration,
    log,
    startChrome: async (wanted = {}) => {
      const { extension: loaded = true, gap } = wanted;
      const built = typeof loaded === "string" ? loaded : await builtExtension();
      child = spawn(
        program,
        [
          `--user-data-dir=${profile}`,
          ...(loaded ? [`--load-extension=${built}`] : []),
          "--remote-debugging-pipe",
          "--enable-unsafe-extension-debugging",
          // Chrome on Linux takes the proxy this run's own programs are kept in by (`closedRun.ts`).
          "--no-proxy-server",
          "--no-first-run",
          "--no-default-browser-check",
          "--use-mock-keychain",
          "--password-store=basic",
          "--disable-search-engine-choice-screen",
          // The sites here are all on this computer, which Chrome keeps a page it takes for a public one from.
          "--disable-features=LocalNetworkAccessChecks",
          ...(options.site
            ? [
                `--host-resolver-rules=MAP *.example 127.0.0.1:${options.site},MAP *.example. 127.0.0.1:${options.site}`,
                "--ignore-certificate-errors",
              ]
            : []),
          ...(ON_SCREEN ? [] : ["--headless=new"]),
          ...(process.platform === "linux" ? ["--no-sandbox"] : []),
          "about:blank#the-persons-own",
        ],
        { env: chromiumTempEnv(), stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] },
      );
      child.stderr?.on("data", (piece) => log.push(String(piece)));
      person = sidesOf(child);
      const until = Date.now() + 20_000;
      while ((await app.gap()) !== gap) {
        if (Date.now() > until)
          throw new Error(`the app says ${await app.gap()} of it: ${log.join("").slice(-2000)}`);
        await new Promise((done) => setTimeout(done, 20));
      }
    },
    openProfile: async (name) => {
      const second = spawn(
        program,
        [
          `--user-data-dir=${profile}`,
          `--profile-directory=${name}`,
          "--no-first-run",
          "--use-mock-keychain",
          "--password-store=basic",
          ...(process.platform === "linux" ? ["--no-sandbox"] : []),
        ],
        { env: chromiumTempEnv(), stdio: "ignore" },
      );
      running.push(async () => void second.kill("SIGKILL"));
      const until = Date.now() + 20_000;
      const profiles = async () =>
        new Set((await person?.tabs())?.map(({ browserContextId }) => browserContextId)).size;
      const before = await profiles();
      while ((await profiles()) === before) {
        if (Date.now() > until) throw new Error("Chrome opened no other profile");
        await new Promise((done) => setTimeout(done, 50));
      }
    },
    quitChrome: quit,
    person: async () => {
      if (!person) throw new Error("the person's Chrome is not open");
      return person;
    },
  };
  return rig;
}

function sidesOf(child: ChildProcess): PersonsChrome {
  const pipe = new CdpPipe(child.stdio[3] as Writable, child.stdio[4] as Readable);
  const send: PersonsChrome["send"] = (method, params, session) =>
    pipe.send(method, params ?? {}, session);
  return {
    send,
    on: (listener) => void pipe.on(listener),
    tabs: async () => {
      const { targetInfos } = await send<{
        targetInfos: {
          targetId: string;
          url: string;
          title: string;
          type: string;
          browserContextId?: string;
        }[];
      }>("Target.getTargets");
      return targetInfos.filter(({ type }) => type === "page");
    },
    inExtension: async <T>(script: string): Promise<T> => {
      const { targetInfos } = await send<{
        targetInfos: { targetId: string; url: string; title: string; type: string }[];
      }>("Target.getTargets");
      const worker = targetInfos.find(
        ({ type, url }) =>
          type === "service_worker" && url.startsWith(`chrome-extension://${EXTENSION_ID}/`),
      );
      if (!worker) throw new Error("the extension runs no worker");
      const { sessionId } = await send<{ sessionId: string }>("Target.attachToTarget", {
        targetId: worker.targetId,
        flatten: true,
      });
      const { result, exceptionDetails } = await send<{
        result: { value: T };
        exceptionDetails?: { exception?: { description?: string } };
      }>(
        "Runtime.evaluate",
        { expression: script, awaitPromise: true, returnByValue: true },
        sessionId,
      );
      await send("Target.detachFromTarget", { sessionId });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description);
      return result.value;
    },
  };
}

/** A task's browser as the core asks for one, in a tab group of its own. */
export async function ownOpening(
  options: Parameters<typeof opening>[0] & { task?: string; keepsFrom?: readonly string[] } = {},
): Promise<{
  open: HostOwnChromeOpen;
  recorded: Awaited<ReturnType<typeof opening>>["recorded"];
  stopped: { times: number };
  pressed: { times: number };
}> {
  const { open, recorded } = await opening(options);
  const stopped = { times: 0 };
  const pressed = { times: 0 };
  const task = options.task ?? "T-1";
  return {
    open: {
      ...open,
      group: { task, title: `${task} Read the page` },
      keepsFrom: options.keepsFrom ?? [],
      onStopped: () => {
        stopped.times += 1;
      },
      onPressed: () => {
        pressed.times += 1;
      },
    },
    recorded,
    stopped,
    pressed,
  };
}

import { existsSync, linkSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ANTIGRAVITY_PROVIDER_ID } from "@shared/antigravity";
import type { AuthNotice, AuthPromptView } from "@shared/providers";
import { runAntigravityMultiAccount } from "@shared/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgyCommandScenario } from "../../../tests/helpers/agyCommandStandIn";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { AuthInteractionBridge } from "../pi/piAuth";
import type { SessionEvent } from "../session/session";
import { AntigravityAuthBackend } from "./antigravityAuth";
import {
  ANTIGRAVITY_FOLDER_FILE,
  antigravityAccountHome,
  antigravityGeminiDir,
  antigravityTokenFile,
  writeAntigravityFolder,
} from "./antigravityFolder";
import { readUsageReport } from "./antigravityUsage";
import { createAntigravitySessionFactory } from "./session";

/**
 * Intent: the captain's words "our antigravity integration should just use
 * whatever sign-in that lives with their agy cli. we should not separately
 * manage sign-ins", with their answer for a signed-out agy, "Start agy's own
 * sign-in from Infinitary and pass Google's code". While Antigravity keeps
 * one account, connecting asks agy whether it is signed in and otherwise
 * runs agy's own `agy acp --login`, with no folder of Infinitary's and no
 * file-token switch; removing an account sends agy nothing. The stand-in
 * (`tests/helpers/agyCommandStandIn.ts`) plays the program as a real child
 * process; no Google sign-in is used.
 */

const STAND_IN = join(import.meta.dirname, "../../../tests/helpers/agyCommandStandIn.ts");
const LINK = "https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=agy";
const LOGIN_WORDS = `Open this link in a browser to log in with Google:\n\n  ${LINK}\n\nThen paste the authorization code, or the full URL of the page you land on, and press Enter:\n`;

/** What agy keeps of a unified sign-in as files, by their path in `.gemini`: the token and its marker. */
const UNIFIED_FILES = [
  "antigravity-oauth-token-unified",
  "antigravity-oauth-token-unified-session",
].map((name) => join("antigravity-cli", name));

beforeEach(() => runAntigravityMultiAccount(false));
afterEach(() => runAntigravityMultiAccount(true));

function program(scenario: AgyCommandScenario) {
  const dir = scratchDir("infinitary-agy-command-");
  const scenarioPath = join(dir, "scenario.json");
  const logPath = join(dir, "agy-log.jsonl");
  writeFileSync(scenarioPath, JSON.stringify(scenario));
  writeFileSync(logPath, "");
  const home = scratchDir("infinitary-agy-home-");
  const launch = () => ({ command: process.execPath, args: [STAND_IN, scenarioPath, logPath] });
  const backend = new AntigravityAuthBackend({
    program: launch,
    env: () => ({ ...process.env, HOME: home, USERPROFILE: home }),
  });
  const log = () =>
    readFileSync(logPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  return { backend, log, home, launch };
}

function bridge(answer = "") {
  const notices: AuthNotice[] = [];
  const prompts: AuthPromptView[] = [];
  const opened: string[] = [];
  const value: AuthInteractionBridge = {
    prompt: async (prompt) => {
      prompts.push(prompt);
      return answer;
    },
    notify: (notice) => notices.push(notice),
    openExternal: async (url) => {
      opened.push(url);
    },
    signal: new AbortController().signal,
  };
  return { value, notices, prompts, opened };
}

function account() {
  return {
    providerId: ANTIGRAVITY_PROVIDER_ID,
    accountId: "acct_agy",
    dir: scratchDir("infinitary-agy-account-"),
  };
}

/** Every launch the stand-in logged: its arguments and whether the file-token switch was set. */
function launches(log: Record<string, unknown>[]) {
  return log
    .filter((entry) => Array.isArray(entry.args))
    .map((entry) => ({
      args: entry.args as string[],
      fileToken: (entry.env as Record<string, unknown>).AGY_CLI_FORCE_FILE_TOKEN_STORAGE ?? null,
    }));
}

describe("Antigravity on agy's own sign-in", () => {
  it("connects with no Google page when agy is already signed in", async () => {
    const agy = program({ acp: { tier: "Antigravity Starter Quota", turns: [] } });
    const login = bridge();
    const ref = account();

    await agy.backend.login({ ...ref, type: "oauth", bridge: login.value });

    expect(login.opened).toEqual([]);
    expect(login.prompts).toEqual([]);
    const ran = launches(agy.log());
    expect(ran.map((run) => run.args[1])).toEqual(["--gemini-dir"]);
    expect(ran.every((run) => !run.args.includes("--login") && run.fileToken === null)).toBe(true);
    expect(existsSync(join(ref.dir, ANTIGRAVITY_FOLDER_FILE))).toBe(false);
    expect(existsSync(antigravityAccountHome(ref.dir))).toBe(false);
    expect(agy.backend.binding(ref)).toEqual({ via: "antigravity-login" });
  });

  it("runs agy's own sign-in with no folder and no file switch when agy is signed out, passing Google's code", async () => {
    const agy = program({
      acp: { auth: "required", turns: [] },
      login: { stdout: LOGIN_WORDS, readCode: true, exit: 0 },
    });
    const login = bridge("4/0Abc-code");
    const ref = account();

    await agy.backend.login({ ...ref, type: "oauth", bridge: login.value });

    expect(login.opened).toEqual([LINK]);
    expect(login.prompts.map((prompt) => prompt.kind)).toEqual(["manual_code"]);
    // The check, the version question and, once agy's own sign-in ends, the
    // read of what it offers ask agy in a scratch folder of the account's own.
    const scratch = join(ref.dir, "check");
    const ran = launches(agy.log());
    expect(ran.map((run) => run.args)).toEqual([
      ["acp", "--gemini-dir", scratch],
      ["acp", "--gemini-dir", scratch],
      ["acp", "--login"],
      ["acp", "--gemini-dir", scratch],
    ]);
    expect(ran.every((run) => run.fileToken === null)).toBe(true);
    expect(agy.log()).toContainEqual({ code: "4/0Abc-code" });
    expect(existsSync(join(ref.dir, ANTIGRAVITY_FOLDER_FILE))).toBe(false);
    expect(existsSync(antigravityAccountHome(ref.dir))).toBe(false);
  });

  // #2565: on WSL agy keeps its unified sign-in as files, a token and an empty
  // marker, and looks for both in the folder it is given. The app's folders
  // lacked the marker, so agy answered signed out and refused a second sign-in.
  it("finds a unified sign-in agy keeps as files in every folder the app gives it", async () => {
    const model = { id: "gemini-3-pro", name: "Gemini 3 Pro" };
    const agy = program({
      needsInFolder: UNIFIED_FILES,
      acp: { models: [model], currentModel: model.id, turns: [[{ say: "Done." }]] },
      login: {
        stderr: "unified Google session is active; run 'agy login' to sign in again\n",
        exit: 1,
      },
      print: { stdout: readFileSync("tests/fixtures/antigravity/usage-report.json", "utf8") },
    });
    for (const file of UNIFIED_FILES) {
      mkdirSync(join(agy.home, ".gemini", file, ".."), { recursive: true });
      writeFileSync(join(agy.home, ".gemini", file), "");
    }
    const ref = account();

    const login = bridge();
    await agy.backend.login({ ...ref, type: "oauth", bridge: login.value });
    expect(login.opened).toEqual([]);

    expect(await agy.backend.checkOffers(ref)).toMatchObject({ outcome: "opened" });

    const allowance = await readUsageReport({
      launch: agy.launch,
      env: { ...process.env, HOME: agy.home, USERPROFILE: agy.home },
      readHome: join(ref.dir, "usage-home"),
    });
    expect(allowance.status).toBe("ok");

    const recordDir = scratchDir("infinitary-agy-record-");
    const homeWas = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    Object.assign(process.env, { HOME: agy.home, USERPROFILE: agy.home });
    try {
      const session = await createAntigravitySessionFactory({
        clientVersion: "9.9.9-test",
        home: agy.home,
        launch: () => ({ command: process.execPath, args: [...agy.launch().args, "acp"] }),
      }).open(
        codingSpec({
          binding: { backend: "antigravity", accountId: ref.accountId },
          cwd: scratchDir("infinitary-agy-project-"),
          recordDir,
        }),
      );
      const events: SessionEvent[] = [];
      session.subscribe((event) => events.push(event));
      try {
        await session.prompt("Begin.");
        expect(events.filter((event) => event.type === "turn_failed")).toEqual([]);
      } finally {
        session.dispose();
        await session.closed();
      }
    } finally {
      for (const [name, value] of Object.entries(homeWas))
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    for (const file of UNIFIED_FILES) {
      await expect.poll(() => existsSync(join(recordDir, "antigravity", file))).toBe(false);
      expect(readFileSync(join(agy.home, ".gemini", file), "utf8")).toBe("");
    }
    expect(launches(agy.log()).every((run) => !run.args.includes("--login"))).toBe(true);
  });

  it("removes an account with a folder sign-in by emptying its token, sending agy nothing", async () => {
    const agy = program({ acp: { turns: [] } });
    const ref = account();
    const geminiDir = writeAntigravityFolder(ref.dir);
    mkdirSync(join(geminiDir, "antigravity-cli"), { recursive: true });
    writeFileSync(antigravityTokenFile(geminiDir), "stand-in token bytes");
    // A second name for the token, as an agy still running would hold it open.
    const held = join(scratchDir("infinitary-agy-held-"), "token");
    linkSync(antigravityTokenFile(geminiDir), held);

    expect(agy.backend.binding(ref)).toEqual({ via: "antigravity-login" });
    expect(await agy.backend.logout(ref)).toEqual({ login: "kept" });

    expect(statSync(held).size).toBe(0);
    expect(existsSync(antigravityAccountHome(ref.dir))).toBe(false);
    expect(existsSync(join(ref.dir, ANTIGRAVITY_FOLDER_FILE))).toBe(false);
    expect(existsSync(antigravityGeminiDir(ref.dir))).toBe(false);
    expect(agy.log()).toEqual([]);
  });
});

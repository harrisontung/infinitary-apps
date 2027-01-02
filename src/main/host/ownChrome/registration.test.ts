import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { hostEnv } from "../../../core/hostEnv";
import { EXTENSION_ID, RELAY_NAME } from "../../../shared/ownChrome/wire";
import { personsChrome } from "./personsChrome";
import {
  launcherText,
  listening,
  type RelayRegistration,
  register,
  unregister,
} from "./registration";

const posix = process.platform === "win32" ? describe.skip : describe;

/** Folders and words a shell would read otherwise. */
function awkward(): RelayRegistration {
  const folder = scratchDir("own-chrome-registration-");
  const program = join(folder, "it's $HOME `here`.sh");
  writeFileSync(program, '#!/bin/sh\nprintf "%s|" "$@"\n', { mode: 0o700 });
  return {
    platform: "linux",
    folder: join(folder, "a relay"),
    manifests: join(folder, "Chrome's own", "NativeMessagingHosts"),
    program,
    words: ["chrome-relay", "/tmp/$(a) 'socket'"],
  };
}

posix("the relay Chrome starts", () => {
  it("is this person's alone, for this extension alone, and goes away whole", async () => {
    const registration = awkward();
    await register(registration);
    const manifest = join(registration.manifests, `${RELAY_NAME}.json`);
    const { path, allowed_origins, type } = JSON.parse(readFileSync(manifest, "utf8"));
    expect({ allowed_origins, type }).toEqual({
      allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
      type: "stdio",
    });
    expect(statSync(path).mode & 0o777).toBe(0o700);
    await unregister(registration);
    expect([manifest, path].map((file) => existsSync(file))).toEqual([false, false]);
  });

  it("starts the app's program only while the app listens, its words as they are", async () => {
    const registration = awkward();
    await register(registration);
    const start = () =>
      execFileSync(join(registration.folder, "relay.sh"), ["chrome-extension://x/"], {
        env: hostEnv(),
        encoding: "utf8",
      });
    expect(start()).toBe("");
    await listening(registration, true);
    expect(start()).toBe("chrome-relay|/tmp/$(a) 'socket'|");
    await listening(registration, false);
    expect(start()).toBe("");
  });
});

it("writes a Windows launcher whose percent signs name no variable", () => {
  const text = launcherText({
    platform: "win32",
    folder: "C:\\relay",
    manifests: "",
    program: "C:\\100%PATH%\\Infinitary.exe",
    words: ["chrome-relay", "\\\\.\\pipe\\own"],
  });
  expect(text).toContain('"C:\\100%%PATH%%\\Infinitary.exe" "chrome-relay" "\\\\.\\pipe\\own"\r\n');
});

posix("the person's Chrome", () => {
  it.each([
    ["darwin", ["Library", "Application Support", "Google", "Chrome"]],
    ["linux", [".config", "google-chrome"]],
  ] as const)("is open on %s while the process its lock names lives", async (platform, at) => {
    const home = scratchDir("own-chrome-home-");
    const data = join(home, ...at);
    mkdirSync(data, { recursive: true });
    const chrome = personsChrome({ platform, home, env: {} });
    expect(chrome.manifests).toBe(join(data, "NativeMessagingHosts"));
    expect(await chrome.runs()).toBe(false);
    symlinkSync(`my-computer-${process.pid}`, join(data, "SingletonLock"));
    expect(await chrome.runs()).toBe(true);
  });

  it("is not open when a crash left its lock behind", async () => {
    const home = scratchDir("own-chrome-home-");
    const data = join(home, ".config", "google-chrome");
    mkdirSync(data, { recursive: true });
    // Past any process number macOS or Linux gives.
    symlinkSync("my-computer-99999999", join(data, "SingletonLock"));
    expect(await personsChrome({ platform: "linux", home, env: {} }).runs()).toBe(false);
  });
});

it("is not open on Windows while no lock file of Chrome's is there", async () => {
  const local = scratchDir("own-chrome-local-");
  const chrome = personsChrome({
    platform: "win32",
    home: "C:\\Users\\a",
    env: { LOCALAPPDATA: local },
  });
  expect(await chrome.runs()).toBe(false);
});

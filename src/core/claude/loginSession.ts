import { execFile } from "node:child_process";
import * as m from "@shared/i18n/messages.generated";
import { hostEnv } from "../hostEnv";
import { hostPlatform } from "../platform";

/**
 * Claude Code keeps its login in macOS's Keychain, which stays locked while
 * nobody is logged in to that Mac, so a sign-in there would run its whole
 * course and save nothing (docs/claude-client.md). launchd knows a user's
 * `gui` domain only while they are logged in; asking for it touches no
 * Keychain. Every other system, and a Mac that cannot be asked, reads as
 * logged in: the sign-in itself then says how it went.
 */
export function hasLoginSession(): Promise<boolean> {
  const uid = process.getuid?.();
  if (hostPlatform() !== "darwin" || uid === undefined) return Promise.resolve(true);
  return new Promise((resolve) => {
    execFile(
      "/bin/launchctl",
      ["print", `gui/${uid}`],
      { env: hostEnv(), timeout: 5_000, maxBuffer: 16 * 1024 * 1024 },
      (error) => resolve(typeof error?.code !== "number"),
    );
  });
}

/** Claude has nowhere to keep a login on this Mac until somebody logs in to it. */
export class NoLoginSessionError extends Error {
  constructor() {
    super(m.accountsClaudeNobodyLoggedIn({ here: m.placeThisComputer() }));
    this.name = "NoLoginSessionError";
  }
}

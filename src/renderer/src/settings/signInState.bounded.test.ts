import type { AccountView } from "@shared/accounts";
import { BEDROCK_PROVIDER_ID, CLAUDE_PROVIDER_ID } from "@shared/providers";
import type { QuotaProviderView } from "@shared/quota";
import { signInStateOf } from "@shared/signInState";
import { expect, it } from "vitest";
import { rowView } from "./accountRows";

// The goal behind it: a first mate card asked for three sign-ins when one was lost, because a failed
// allowance reading was taken for a lost sign-in.
//
// 1. An account the first mate reads as signed out is exactly one whose row in Settings asks for a
//    sign-in.
// 2. A reading changes an account's sign-in only when the provider refused the sign-in itself.
//
// Bounded check: every mix of the facts below, on the real functions. Not reached: a paused account,
// one its computer cannot run, one still on the Terminal's login and a Bedrock profile that could not
// be read, whose rows say something else first or offer a sign-in that was not lost.

const NOW = Date.parse("2027-01-01T09:11:00Z");
const gateway = { source: "claude-settings", said: "401" } as const;

const HOLDS: AccountView["cutOff"][] = [
  undefined,
  { class: "signed_out", since: NOW },
  { class: "signed_out", since: NOW, gateway },
  { class: "signed_out", since: NOW, gateway: { ...gateway, accepted: true } },
  { class: "refused", since: NOW },
  { class: "no_headroom", since: NOW, resetsAt: NOW + 1 },
  { class: "no_headroom", since: NOW, resetsAt: NOW - 1 },
];
const STATUSES = [
  "ok",
  "auth_required",
  "rate_limited",
  "unavailable",
  "not_measured",
  "error",
  "skipped",
] as const;

const accounts = [CLAUDE_PROVIDER_ID, "openai-codex", BEDROCK_PROVIDER_ID].flatMap((providerId) =>
  [true, false].flatMap((connected) =>
    [true, false].flatMap((needsReauth) =>
      HOLDS.map(
        (cutOff): AccountView => ({
          id: "acct",
          providerId,
          kind: "subscription_oauth",
          label: "Work",
          enabled: true,
          connected,
          needsReauth,
          pinned: false,
          createdAt: 0,
          ...(cutOff ? { cutOff } : {}),
        }),
      ),
    ),
  ),
);
const readings = STATUSES.flatMap((status) =>
  [true, false].flatMap((stale) =>
    [undefined, NOW - 600_000].flatMap((measuredAt) =>
      [undefined, "credential_unavailable"].map(
        (reason): QuotaProviderView => ({
          provider: "claude",
          label: "Claude",
          accountId: "acct",
          status,
          stale,
          windows: [],
          ...(measuredAt ? { measuredAt } : {}),
          ...(reason ? { reason } : {}),
        }),
      ),
    ),
  ),
);

it("reads an account as signed out exactly when its row in Settings asks for a sign-in", () => {
  for (const account of accounts)
    for (const row of [undefined, ...readings])
      expect(signInStateOf(account, row, NOW), JSON.stringify({ account, row })).toBe(
        rowView(account, row, NOW).signIn ? "signed out" : "signed in",
      );
});

it("never changes a sign-in for a reading that failed or is old", () => {
  for (const account of accounts)
    for (const row of readings.filter(({ status }) => status !== "auth_required"))
      expect(signInStateOf(account, row, NOW), JSON.stringify({ account, row })).toBe(
        signInStateOf(account, undefined, NOW),
      );
});

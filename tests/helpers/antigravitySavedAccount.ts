import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ANTIGRAVITY_PROVIDER_ID } from "@shared/antigravity";
import { type AccountBackend, statusFromHealth } from "../../src/core/accounts/accountBackend";
import { antigravityAvailableModels } from "../../src/core/antigravity/antigravityModels";
import { appPathsFor } from "../../src/core/paths";
import { AccountVault } from "../../src/core/pi/accountVault";
import { scratchDir } from "./scratchDirs";

export const SAVED_ID = "acct_agy_saved";

const CREATED_AT = 3;

/** A vault holding one saved Antigravity account whose sign-in answers healthy. */
export function savedAccountVault() {
  const paths = appPathsFor(scratchDir("infinitary-vault-"));
  mkdirSync(paths.accountsDir, { recursive: true });
  // The entry a sign-in writes, which is also how an account saved before Antigravity was removed reads.
  writeFileSync(
    join(paths.accountsDir, "registry.json"),
    JSON.stringify({
      version: 1,
      accounts: [
        {
          id: SAVED_ID,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          kind: "subscription_oauth",
          label: "Personal",
          enabled: true,
          createdAt: CREATED_AT,
        },
      ],
      pins: {},
    }),
  );
  const backend: AccountBackend = {
    id: "antigravity",
    authTypes: () => ["oauth"],
    login: async () => {},
    logout: async () => ({ login: "kept" }),
    health: async () => ({ state: "healthy", authType: "oauth" }),
    renew: async () => ({ outcome: "unsupported" }),
    status: async () => statusFromHealth({ state: "healthy", authType: "oauth" }),
    binding: () => ({ via: "antigravity-login" }),
  };
  return AccountVault.create(paths, {
    backends: [backend],
    // The shipped list, which serves until an account's own read succeeds
    // (`createAccountStore`).
    modelsForAccount: ({ providerId }) =>
      providerId === ANTIGRAVITY_PROVIDER_ID ? antigravityAvailableModels() : [],
  });
}

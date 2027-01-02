import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Core } from "@core/index";
import type { KeyringPassword, SecretCustody } from "@core/secrets/custody";
import { disposableCustody, standInKeyring } from "./disposableCustody";
import { keyringAgent } from "./keyringAgent";

/** The passwords the cards-keyring part types; none is ever a real one. */
const PASSWORDS = {
  made: "invented-harbor-keyring",
  wrong: "invented-wrong-keyring",
};

/** A computer with no secret store yet, the line that installs one, what runs it, what locks the keyring, and what its restart does to the store. */
type Store = {
  custody: SecretCustody;
  keyringPassword: KeyringPassword;
  storeInstall(): Promise<{ install?: string; installRestarts?: boolean }>;
  install(line: string): Promise<void>;
  lock(): Promise<void>;
  restart(): Promise<void>;
};

function standIn(): Store {
  const custody = disposableCustody();
  custody.lacks = "no-store";
  const lock = async () => {
    custody.state = "locked";
  };
  return {
    custody,
    keyringPassword: standInKeyring(custody, ""),
    storeInstall: async () => ({ install: "sudo apt install gnome-keyring libsecret-1-0" }),
    install: async () => {
      custody.lacks = "no-keyring";
    },
    lock,
    restart: lock,
  };
}

/**
 * The cards-keyring part's computer (docs/secrets.md, "From a phone"): a Linux
 * server with no screen and no secret store. It is a stand-in in
 * memory unless `PHONE_KEYRING_AGENT` names the command, a JSON list, that
 * serves a real GNOME Keyring (`scripts/linux-keyring/agent.ts`).
 */
export function phoneKeyring() {
  const agent = process.env.PHONE_KEYRING_AGENT;
  const store: Store = agent ? keyringAgent(JSON.parse(agent)) : standIn();
  const { custody, keyringPassword, storeInstall } = store;
  const state = async () => ({
    missing: (await custody.setup?.()) === "no-keyring",
    locked: (await keyringPassword.locked?.()) === true,
  });
  return {
    secrets: {
      custody,
      keyringPassword,
      storeInstall,
      screen: async () => false,
      unlock: async () => "locked" as const,
    },
    async command(
      core: Core,
      root: string,
      route: string,
      restart: () => Promise<void>,
    ): Promise<unknown> {
      if (route === "GET keyring-state") return { ...PASSWORDS, ...(await state()) };
      // Runs the line the phone shows, as its person would on the computer.
      if (route === "POST keyring-install") {
        const { install } = await storeInstall();
        if (!install) throw new Error("The phone shows no line for this system");
        await store.install(install);
        return { ran: install, ...(await state()) };
      }
      if (route === "POST keyring-restart") {
        await store.restart();
        await restart();
        return state();
      }
      if (route === "POST keyring-lock") {
        await store.lock();
        return state();
      }
      // No file this computer wrote, and no card it shows, may hold a typed password in any plain writing of it.
      if (route === "GET keyring-kept-nowhere") {
        const cards = JSON.stringify(await core.dispatch("inf:cards:list", []));
        const words = Object.values(PASSWORDS).flatMap((word) => {
          const bytes = Buffer.from(word);
          return [word, bytes.toString("base64").replace(/=+$/, ""), bytes.toString("hex")];
        });
        const files = readdirSync(root, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => join(entry.parentPath, entry.name));
        const holding = files.filter((file) => {
          const bytes = readFileSync(file);
          return words.some((word) => bytes.includes(word));
        });
        return {
          files: files.length,
          holding: holding.length + words.filter((word) => cards.includes(word)).length,
        };
      }
      return undefined;
    },
  };
}

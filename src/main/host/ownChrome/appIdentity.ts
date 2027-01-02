import { webcrypto } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { writePrivate } from "@core/devices/identity";
import { HostOwnChromeRefused } from "@core/host";
import type { SecretCustody } from "@core/secrets/custody";
import { type Identity, identityOf, newIdentityKeys } from "@shared/ownChrome/channel";

/**
 * The app's lasting key to its extension, which an extension that joined
 * answers from then on (docs/task-browser.md, "The app's key"): made once and
 * kept in the computer's own secret store, under a name of its own. It never
 * falls back to a file: whoever reads the key can pose as the app in the
 * person's Chrome.
 */

type KeyStore = Required<Pick<SecretCustody, "read" | "write" | "remove">>;

const KEY = { name: "ECDSA", namedCurve: "P-256" } as const;

/**
 * `fresh` is no extension joined yet, so a key the store holds back is made
 * again too, where the store lets the old one go. One that is gone or cannot
 * be read is made again whatever joined: waiting would not bring it back.
 */
export async function appIdentity(
  store: SecretCustody | undefined,
  fresh: boolean,
): Promise<Identity> {
  const kept = await read(store);
  if (typeof kept !== "string") return kept;
  if (kept === "closed") {
    const gone = fresh ? await store?.remove?.("root").catch(() => undefined) : undefined;
    if (gone !== "removed") throw new HostOwnChromeRefused("no-key");
  }
  const { subtle } = webcrypto;
  const pair = await newIdentityKeys(true);
  const bytes = Buffer.from(
    JSON.stringify({
      publicKey: await subtle.exportKey("jwk", pair.publicKey),
      privateKey: await subtle.exportKey("jwk", pair.privateKey),
    }),
  );
  await store?.write("root", bytes).catch(() => undefined);
  bytes.fill(0);
  // Read back, so a key the store did not keep never joins an extension.
  const made = await read(store);
  if (typeof made === "string") throw new HostOwnChromeRefused("no-key");
  return made;
}

async function read(store: SecretCustody | undefined): Promise<Identity | "absent" | "closed"> {
  const found = await store?.read("root").catch(() => undefined);
  if (found?.kind === "absent") return "absent";
  if (found?.kind !== "value") return "closed";
  const { subtle } = webcrypto;
  try {
    const kept = JSON.parse(found.bytes.toString("utf8")) as Record<
      "publicKey" | "privateKey",
      JsonWebKey
    >;
    return await identityOf({
      publicKey: await subtle.importKey("jwk", kept.publicKey, KEY, true, ["verify"]),
      privateKey: await subtle.importKey("jwk", kept.privateKey, KEY, false, ["sign"]),
    } as CryptoKeyPair);
  } catch {
    return "absent";
  } finally {
    found.bytes.fill(0);
  }
}

/** A run from source on a folder of its own, as every test is, reaches no secret store of the person's. */
export function keyFile(file: string): KeyStore {
  return {
    read: async () => {
      try {
        return { kind: "value", bytes: await readFile(file) };
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ENOENT"
          ? { kind: "absent" }
          : { kind: "unavailable" };
      }
    },
    write: async (_slot, bytes) => {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      writePrivate(file, bytes.toString("utf8"));
      return "stored";
    },
    remove: async () => {
      await rm(file, { force: true });
      return "removed";
    },
  };
}

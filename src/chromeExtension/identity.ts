import { type Identity, identityOf, newIdentityKeys } from "@shared/ownChrome/channel";

/**
 * The extension's own lasting key and the one app it answers to, kept in its
 * own database in the person's Chrome. The private half is made so that not
 * even this extension can read it, and the first app that proves itself is
 * the only one it answers from then on: another program that puts itself in
 * the relay's place later is refused. Removing the extension forgets both.
 */

const STORE = "ends";

function asked<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
  const opening = indexedDB.open("infinitary", 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
  return (await asked(opening)).transaction(STORE, mode).objectStore(STORE);
}

/** What a name holds, or what it was just given; one transaction, so two starts at once agree. */
async function keep<T>(name: string, made: T): Promise<T> {
  const kept = await store("readwrite");
  const held = await asked<T | undefined>(kept.get(name));
  if (held !== undefined) return held;
  await asked(kept.put(made, name));
  return made;
}

export async function ownIdentity(): Promise<Identity> {
  const held = await asked<CryptoKeyPair | undefined>((await store("readonly")).get("own"));
  return identityOf(held ?? (await keep("own", await newIdentityKeys(false))));
}

/** Whether an app that proved itself is the one this extension answers; the first one is. */
export async function isTheApp(key: string): Promise<boolean> {
  return (await keep("app", key)) === key;
}

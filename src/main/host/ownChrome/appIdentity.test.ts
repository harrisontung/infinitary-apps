import { join } from "node:path";
import type { CustodyRead, SecretCustody } from "@core/secrets/custody";
import { expect, it } from "vitest";
import { disposableCustody } from "../../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { appIdentity, keyFile } from "./appIdentity";

/** Where the app's key to its extension is kept (docs/task-browser.md, "The app's key"). */

it("makes the key once, in the store, and is the same app on every start after", async () => {
  for (const store of [
    disposableCustody() as SecretCustody,
    keyFile(join(scratchDir("infinitary-app-key-"), "own-chrome", "app-key.json")),
  ]) {
    const first = await appIdentity(store, true);
    expect((await appIdentity(store, false)).key).toBe(first.key);
  }
});

it("never makes another while the store holds it back, or where there is no store", async () => {
  const store = disposableCustody();
  const first = await appIdentity(store, true);
  for (const kind of ["locked", "unavailable"] as const) {
    const held: SecretCustody = {
      read: async (): Promise<CustodyRead> => ({ kind }),
      write: (slot, bytes) => store.write(slot, bytes),
      // A locked store lets nothing go.
      remove: async () => kind,
    };
    for (const fresh of [true, false])
      await expect(appIdentity(held, fresh)).rejects.toMatchObject({ gap: "no-key" });
  }
  await expect(appIdentity(undefined, true)).rejects.toMatchObject({ gap: "no-key" });
  expect((await appIdentity(store, false)).key).toBe(first.key);
});

it("replaces a key the store holds back only before an extension joined", async () => {
  const store = disposableCustody();
  const first = await appIdentity(store, true);
  let broken = true;
  const failed: SecretCustody = {
    read: async (slot) => (broken ? { kind: "unavailable" } : store.read(slot)),
    write: (slot, bytes) => store.write(slot, bytes),
    remove: async () => {
      broken = false;
      return "removed";
    },
  };
  await expect(appIdentity(failed, false)).rejects.toMatchObject({ gap: "no-key" });
  expect((await appIdentity(failed, true)).key).not.toBe(first.key);
});

it.each([
  ["is gone from the store", undefined],
  ["cannot be read as a key", "not a key"],
])("makes another where the key %s, though an extension joined", async (_what, left) => {
  const store = disposableCustody();
  const first = await appIdentity(store, true);
  await (left ? store.write("root", Buffer.from(left)) : store.remove?.("root"));
  const next = await appIdentity(store, false);
  expect(next.key).not.toBe(first.key);
  expect((await appIdentity(store, false)).key).toBe(next.key);
});

it("joins nothing with a key the store did not keep", async () => {
  const forgets: SecretCustody = {
    read: async () => ({ kind: "absent" }),
    write: async () => "locked",
  };
  await expect(appIdentity(forgets, true)).rejects.toMatchObject({ gap: "no-key" });
});

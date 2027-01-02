import type { Card } from "@shared/cards";
import type { SecretApprovals } from "@shared/secrets";
import { afterEach, describe, expect, it, vi } from "vitest";
import { disposableCustody, standInKeyring } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { asAView } from "../askedFromAView";
import { KEYRING_FROM_PHONE } from "./fromAWindow";
import { ProtectedSecrets } from "./protected";
import { STORE_ANSWER_MS } from "./remoteDecisions";
import { SecretsSettings } from "./settings";

const PASSWORD = "invented-keyring-password";
const PHONE = { view: "paired-phone", changes: [KEYRING_FROM_PHONE] };
const INSTALL = { install: "sudo apt install gnome-keyring", installRestarts: true };

type Raised = Omit<Card, "author" | "priority" | "status" | "createdAt">;

/** The real controller over disposable custody with a stand-in GNOME Keyring, on a computer with no screen. */
function fixture(options: { linux?: boolean; sealed?: boolean } = {}) {
  const custody = disposableCustody();
  const dir = scratchDir("secrets-keyring-phone-");
  const keyring = standInKeyring(custody, PASSWORD);
  const raised: Raised[] = [];
  const changed = vi.fn();
  let hold: Promise<void> | undefined;
  let owner: ProtectedSecrets | undefined;
  const start = () =>
    new SecretsSettings({
      open: async (initialize) => {
        await hold;
        owner = await ProtectedSecrets.open({
          dir,
          custody,
          initialize,
          environment: () => ({}),
          authentication: { available: async () => true, confirm: async () => true },
        });
        return owner;
      },
      ...(options.linux === false ? {} : { keyringPassword: keyring }),
      ...(options.sealed
        ? { seal: { state: () => "device" as const, recover: async () => "changed" as const } }
        : {}),
      storeInstall: async () => INSTALL,
      screen: async () => false,
      unlock: async () => "locked",
      raise: (card) => raised.push(card),
      withdraw: () => {},
      changed,
    });
  const settings = start();
  return {
    custody,
    keyring,
    raised,
    changed,
    settings,
    start,
    owner: () => {
      if (!owner) throw new Error("Secrets was never opened.");
      return owner;
    },
    holdOpening: (until: Promise<void>) => {
      hold = until;
    },
    read: (from = settings): Promise<SecretApprovals> =>
      asAView(() => from.approvals("phone"), PHONE),
    open: (value: string, create = false, from = settings) =>
      asAView(() => from.openKeyring({ value, create }), PHONE),
    keepOne: () =>
      settings.put({
        label: "Staging deploy token",
        value: "invented-staging-value",
        expectedVersion: 0,
        expectedRevision: null,
        environment: "staging",
      }),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

// Intent: the approved plan for someone whose only controller is a phone (piece keyring-from-phone):
// a Linux home whose store is GNOME Keyring says what it needs, takes its password once, and never
// keeps it; a home whose TPM keeps the key asks nothing (docs/secrets.md, "From a phone").
describe("the keyring password from a phone", () => {
  it("opens a keyring locked since the restart, and a wrong password changes nothing", async () => {
    const f = fixture();
    await f.keepOne();
    f.custody.state = "locked";
    const home = f.start();
    const before = await f.read(home);
    expect(before.availability).toBe("locked");
    expect(before.store).toEqual({
      state: "locked",
      takesPassword: true,
      restart: expect.any(String),
    });

    expect(await f.open("not-the-password", false, home)).toEqual({ answer: "wrong" });
    expect(await f.read(home)).toEqual(before);
    expect(await f.open(PASSWORD, true, home)).toEqual({ answer: "changed" });

    expect(await f.open(PASSWORD, false, home)).toEqual({ answer: "unlocked" });
    const after = await f.read(home);
    expect(after.availability).toBe("available");
    expect(after.store).toBeUndefined();
    expect(f.changed).toHaveBeenCalled();
    for (const sent of f.keyring.sent) expect(sent.every((byte) => byte === 0)).toBe(true);
  });

  it("makes the first keyring, then says it is open with nothing kept", async () => {
    const f = fixture();
    f.custody.lacks = "no-keyring";
    expect((await f.read()).store).toEqual({ state: "no-keyring", takesPassword: true });
    expect(await f.open("chosen-password", true)).toEqual({ answer: "unlocked" });
    expect(f.keyring.password).toBe("chosen-password");
    expect((await f.read()).store).toEqual({ state: "empty", takesPassword: false });
  });

  it("offers the password for a locked keyring that holds nothing of Infinitary's yet", async () => {
    const f = fixture();
    f.keyring.locked = async () => true;
    expect((await f.read()).store).toEqual({ state: "locked", takesPassword: true });
  });

  it("names the install line where there is no store, and sends no password to another store", async () => {
    const f = fixture();
    f.custody.lacks = "no-store";
    expect((await f.read()).store).toEqual({
      state: "no-store",
      takesPassword: false,
      ...INSTALL,
    });
    const other = fixture();
    await other.keepOne();
    other.custody.state = "locked";
    other.keyring.gnome = false;
    expect((await other.read()).store).toEqual({ state: "locked", takesPassword: false });
    expect(await other.open(PASSWORD)).toEqual({ answer: "elsewhere" });
    expect(other.keyring.sent).toEqual([]);
  });

  it("asks nothing where the TPM keeps the key, off Linux, or of a phone without the change", async () => {
    const sealed = fixture({ sealed: true });
    expect((await sealed.read()).store).toBeUndefined();
    expect(await sealed.open(PASSWORD)).toEqual({ answer: "changed" });
    expect(sealed.keyring.sent).toEqual([]);
    expect((await fixture({ linux: false }).read()).store).toBeUndefined();
    const f = fixture();
    const older = await asAView(() => f.settings.approvals("phone"), { view: PHONE.view });
    expect(older.store).toBeUndefined();
  });

  // The captain's brief: on a clean server the first answer took 25 seconds.
  it("answers before a slow first reading, and tells the phone once that reading settles", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.custody.lacks = "no-keyring";
    let release = () => {};
    f.holdOpening(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const first = f.read();
    await vi.advanceTimersByTimeAsync(STORE_ANSWER_MS);
    expect((await first).store).toEqual({ state: "checking", takesPassword: false });
    expect(f.changed).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(f.changed).toHaveBeenCalledTimes(1));

    // Slow again with nothing new: the phone reads the last state, and no notice starts a loop.
    f.holdOpening(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const second = f.read();
    await vi.advanceTimersByTimeAsync(STORE_ANSWER_MS);
    expect((await second).store).toEqual({ state: "no-keyring", takesPassword: true });
    release();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(f.changed).toHaveBeenCalledTimes(1);
  });

  it("draws a card that waited on the store again once the phone opened it", async () => {
    const f = fixture();
    f.custody.lacks = "no-keyring";
    await f.settings.askToKeep("task-1", {
      id: "deploy-key",
      reason: "To deploy the site",
      secrets: [{ name: "DEPLOY_KEY" }],
    });
    expect(f.raised).toHaveLength(1);
    expect(f.raised[0]?.body).toContain("no screen");
    await f.open("chosen-password", true);
    expect(f.raised).toHaveLength(2);
    expect(f.raised[1]?.id).toBe(f.raised[0]?.id);
    expect(f.raised[1]?.body).not.toContain("no screen");
    // Nothing the ask's card, or any other, says holds the password.
    expect(JSON.stringify(f.raised)).not.toContain("chosen-password");
  });

  it("tells the phone to read again when a waiting ask is asked again after the keyring locked", async () => {
    const f = fixture();
    await f.keepOne();
    const ask = {
      id: "deploy",
      reason: "Deploy the site",
      secrets: [{ name: "Deploy key", place: "Live" }],
    };
    await f.settings.askToKeep(null, ask);
    f.custody.state = "locked";
    f.changed.mockClear();

    await f.settings.askToKeep(null, ask);
    expect(f.changed).toHaveBeenCalledOnce();
    expect((await f.read()).store).toMatchObject({ state: "locked", takesPassword: true });
  });

  // This and the next one once read as a keyring not answering.
  it("asks the phone nothing while Secrets is started over", async () => {
    const f = fixture();
    await f.keepOne();
    f.custody.slots.clear();
    const write = f.custody.write;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writes = vi.spyOn(f.custody, "write").mockImplementation(async (slot, bytes) => {
      await held;
      return write(slot, bytes);
    });
    const replaced = f.settings.action({ kind: "start-over" });
    await vi.waitFor(() => expect(writes).toHaveBeenCalled());
    const during = await f.read();
    expect(during.availability).toBe("unavailable");
    expect(during.store).toBeUndefined();
    release();
    expect((await replaced).availability).toBe("available");
  });

  it("names restarting Infinitary once a save could not be confirmed, and takes no password then", async () => {
    const f = fixture();
    await f.keepOne();
    const owner = f.owner();
    const proposal = owner.proposeAuthority({ rules: [], devices: [] });
    if (!proposal) throw new Error("No fixture authority.");
    const proof = await owner.confirmAuthority(proposal.digest, Date.now() + 300_000, "Save rules");
    vi.spyOn(f.custody, "write").mockRejectedValue(new Error("Invented lost reply."));
    await expect(owner.saveAuthority(proposal.authority, proof)).rejects.toThrow("lost reply");
    expect((await f.read()).store).toEqual({ state: "restart", takesPassword: false });
    expect(await f.open(PASSWORD)).toEqual({ answer: "restart" });
    expect(f.keyring.sent).toEqual([]);
  });

  it("names the computer's own screen on the card where the store takes no typed password", async () => {
    const f = fixture();
    await f.keepOne();
    f.custody.state = "locked";
    f.keyring.gnome = false;
    await f.settings.askToKeep("task-1", {
      id: "deploy-key",
      reason: "To deploy the site",
      secrets: [{ name: "DEPLOY_KEY" }],
    });
    expect(f.raised.at(-1)?.body).toContain("opens its secret store.");
    expect(f.raised.at(-1)?.body).not.toContain("password");
  });
});

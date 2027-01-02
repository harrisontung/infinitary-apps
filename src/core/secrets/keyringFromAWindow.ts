import type { RestartLock } from "@shared/channels/secrets";
import { HOME } from "@shared/deviceNames";
import {
  SECRET_ASK_CARD_WORDS,
  SECRETS_KEYRING_WORDS,
  type SecretKeyring,
  type SecretKeyringInput,
  type SecretStore,
  type SecretsView,
} from "@shared/secrets";
import { askingView, askingViewLists } from "../askedFromAView";
import type { CustodySetup, KeyringPassword } from "./custody";
import { LINUX_SEALED_SECRETS, LINUX_TPM_ACCESS } from "./fromAWindow";
import type { ProtectedSecrets } from "./protected";
import type { SecretsSettingsOptions } from "./settings";

/**
 * Unlock and Set up keyring where the store's prompt cannot help: from a
 * window on another computer, a phone, and on a first mate's computer with no
 * screen (docs/secrets.md, "From a window on another computer", "Opening GNOME
 * Keyring with its password" and "From a phone"). `SecretsSettings` asks these; they hold no state.
 */

/** What the store's own readings take of the controller's options. */
export type StoreHost = Pick<SecretsSettingsOptions, "keyringPassword" | "seal" | "storeInstall">;

/**
 * Whether Unlock or Set up keyring would take a typed keyring password: only
 * while one of them is offered, and only where the store is GNOME Keyring,
 * read from the bus.
 */
export async function keyringPasswordHere(
  host: SecretsSettingsOptions,
  availability: SecretsView["availability"],
  setup: SecretsView["setup"],
  copyLocked = false,
): Promise<boolean> {
  // A window that cannot see a seal must not get a plain Unlock instead.
  if (sealed(host)) return copyLocked && (await host.keyringPassword?.offered()) === true;
  const needed =
    setup === "no-keyring" ||
    (setup === undefined && (availability === "locked" || availability === "unavailable"));
  return needed && (await host.keyringPassword?.offered()) === true;
}

/**
 * What Unlock without a password answers instead of running the store's
 * prompt, or undefined where the prompt may run: a window on another computer
 * never runs it, and neither does a computer with no screen to show it on.
 */
export async function unlockWithoutPrompt(
  host: { screen?: () => Promise<boolean>; keyringPassword?: KeyringPassword },
  asked: { remote: string | undefined; lacking: CustodySetup | undefined; there: string },
  onlyThere: () => string,
): Promise<string | undefined> {
  if (asked.remote)
    return asked.lacking === "no-store"
      ? onlyThere()
      : SECRETS_KEYRING_WORDS.screenThere(asked.there);
  if (asked.lacking !== "no-store" && host.screen && !(await host.screen()))
    return SECRETS_KEYRING_WORDS.noScreen((await host.keyringPassword?.offered()) === true);
  return undefined;
}

/**
 * Unlock or Set up keyring with the keyring password a window or a phone
 * typed: GNOME Keyring's own password methods, never a prompt, and the
 * store's lock state after is the answer. The password lives only in this
 * request and is zeroed after.
 */
export async function openWithKeyringPassword(
  keyring: KeyringPassword | undefined,
  password: SecretKeyringInput,
): Promise<Exclude<SecretKeyring["answer"], "restart">> {
  const bytes = Buffer.from(password.value, "utf8");
  try {
    if (!keyring || !(await keyring.offered())) return "elsewhere";
    const answer = await keyring.open(bytes, password.create);
    if (answer === "still-locked") return "wrong";
    return answer === "unavailable" ? "unanswered" : answer;
  } finally {
    bytes.fill(0);
  }
}

/** The answer as a window's Secrets page says it: null once open. */
function openedWords(
  answer: Awaited<ReturnType<typeof openWithKeyringPassword>>,
  there: string,
): string | null {
  if (answer === "unlocked") return null;
  if (answer === "elsewhere") return SECRETS_KEYRING_WORDS.screenThere(there);
  return SECRETS_KEYRING_WORDS[answer](there);
}

/** A phone's typed password; a home whose TPM keeps the key takes none. */
export async function openFromPhone(
  host: StoreHost,
  owner: ProtectedSecrets,
  password: SecretKeyringInput,
): Promise<SecretKeyring["answer"]> {
  if (owner.needsRestart()) return "restart";
  if (sealed(host)) return "changed";
  return openWithKeyringPassword(host.keyringPassword, password);
}

/**
 * What this computer's own store needs, as a phone reads it (docs/secrets.md,
 * "From a phone"): only where Linux keeps the key in the Secret Service, and
 * only while that store, not a recovery or a lost key, keeps Secrets shut.
 */
export async function storeNeeds(
  host: StoreHost,
  owner: ProtectedSecrets,
  availability: SecretsView["availability"],
): Promise<SecretStore | undefined> {
  const keyring = host.keyringPassword;
  if (!keyring || sealed(host) || owner.beingReplaced()) return undefined;
  if (owner.needsRestart()) return { state: "restart", takesPassword: false };
  if (
    availability !== "locked" &&
    availability !== "uninitialized" &&
    availability !== "unavailable"
  )
    return undefined;
  if (availability === "unavailable" && owner.silent())
    return { state: "unanswered", takesPassword: false };
  const setup = availability === "locked" ? undefined : await owner.setup(availability);
  if (setup === "no-store") {
    const install = await host.storeInstall?.().catch(() => undefined);
    return { state: "no-store", takesPassword: false, ...install };
  }
  const takesPassword = await keyring.offered();
  if (setup === "no-keyring") return { state: "no-keyring", takesPassword };
  if (availability === "unavailable") return { state: "unanswered", takesPassword: false };
  // A keyring that holds nothing of Infinitary's yet reads empty even while it is locked.
  const locked = availability === "locked" || (await keyring.locked?.()) === true;
  return locked ? { state: "locked", takesPassword } : { state: "empty", takesPassword: false };
}

function sealed(host: StoreHost): boolean {
  const seal = host.seal?.state();
  return !!seal && seal !== "access" && seal !== "libraries";
}

export function failedSeal(host: SecretsSettingsOptions): boolean {
  const seal = host.seal?.state();
  return seal === "recover" || seal === "no-copy" || seal === "unavailable";
}

export function sealReading(host: SecretsSettingsOptions): SecretsView["seal"] {
  const seal = host.seal?.state();
  const remote = askingView();
  if (seal && remote && (!host.controller?.(remote) || !askingViewLists(LINUX_SEALED_SECRETS)))
    return undefined;
  return seal;
}

export async function restartDetails(
  host: SecretsSettingsOptions,
  availability: "locked" | "unavailable",
  verifyTpm: boolean,
): Promise<Omit<RestartLock, "id">> {
  const seal = sealReading(host);
  const takesPassword =
    seal === "recover" || (await keyringPasswordHere(host, availability, undefined));
  const setup =
    availability === "locked" &&
    (seal === "access" || seal === "libraries") &&
    (!askingView() || askingViewLists(LINUX_TPM_ACCESS))
      ? await host.seal?.setup?.(verifyTpm)
      : undefined;
  return {
    computer: host.homeName?.() ?? HOME.the,
    takesPassword,
    ...(seal ? { seal } : {}),
    ...(setup ? { setup } : {}),
  };
}

export async function lockedCopy(host: SecretsSettingsOptions, seal: SecretsView["seal"]) {
  return (seal === "user" || seal === "device") && (await host.seal?.copyLocked?.()) === true;
}

/** An ordinary Unlock never spends a password to replace a home. */
export async function unlockStorage(
  host: SecretsSettingsOptions,
  owner: ProtectedSecrets,
  password: { value: string; create: boolean; recover?: true } | undefined,
  asked: { remote: string | undefined; there: string },
  onlyThere: () => string,
): Promise<string | null> {
  if (
    password?.recover ||
    (sealed(host) && (password?.create || !(await lockedCopy(host, sealReading(host)))))
  )
    return SECRETS_KEYRING_WORDS.changed(asked.there);
  if (password)
    return openedWords(await openWithKeyringPassword(host.keyringPassword, password), asked.there);
  const lacking = await owner.setup();
  const refused = await unlockWithoutPrompt(host, { ...asked, lacking }, onlyThere);
  if (refused !== undefined) return refused;
  const unlocked = lacking === "no-store" ? "locked" : host.unlock ? await host.unlock() : "opened";
  if (unlocked === "opened") return null;
  const setup = await owner.setup();
  return setup
    ? SECRET_ASK_CARD_WORDS.setup(setup, true).title
    : SECRET_ASK_CARD_WORDS.stillLocked(unlocked, asked.there);
}

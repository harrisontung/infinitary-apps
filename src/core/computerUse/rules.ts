import { APP_IDENTITIES } from "@shared/codeNames";

/**
 * What no task may use, whatever the person allowed (docs/computer-use.md,
 * "What is refused by name").
 */

/** What a command reads under the policy `disableComputerUse`, in its task's shell. */
// i18n-exempt: read by a crewmate's command, in English
export const COMPUTER_USE_POLICY_OFF =
  "Your organization turned computer use off with the disableComputerUse policy. Nothing was read or used.";

const INFINITARY_APPS = Object.values(APP_IDENTITIES).map(({ bundleId }) => bundleId);

/** macOS's own questions, by the apps that draw them. */
const SYSTEM_QUESTIONS = [
  "com.apple.UserNotificationCenter",
  "com.apple.SecurityAgent",
  "com.apple.coreservices.uiagent",
  "com.apple.accessibility.universalAccessAuthWarn",
  "com.apple.authorizationhost",
  "com.apple.LocalAuthentication.UIAgent",
  "com.apple.LocalAuthentication.UIHost",
  "com.apple.coreauthui",
  "com.apple.security.authorizationhost",
  "com.apple.CoreLocationAgent",
];
const LOCK_SCREEN = ["com.apple.loginwindow", "com.apple.ScreenSaver.Engine"];
/** Apps that show a person's passwords, each with every app under its id. */
const PASSWORD_MANAGERS = [
  ...["com.apple.Passwords", "com.apple.keychainaccess", "com.1password", "com.onepassword"],
  ...["com.agilebits", "2BUA8C4S2C.com.agilebits", "2BUA8C4S2C.com.1password"],
  ...["com.bitwarden", "com.dashlane", "com.lastpass", "com.nordsec.nordpass", "com.nordpass"],
  ...["me.proton.pass", "ch.protonmail.pass", "org.keepassxc", "org.keepassx"],
  ...["com.onekeepass.onekeepass", "com.hicknhacksoftware.MacPass", "net.antelle.keeweb"],
  ...["com.markmcguill.strongbox", "in.sinew.Enpass", "in.sinew.Enpass-Desktop"],
  ...["com.keepersecurity.passwordmanager", "com.callpod.keepermac", "com.sibersystems.roboform"],
  ...["com.sibersystems.RoboFormMac", "pw.buttercup.desktop", "app.elpass.macos"],
  ...["app.authpass.authpass", "org.pwsafe.pwsafe", "com.outercorner.secrets"],
  ...["com.outercorner.secrets4"],
];

function isOneOf(ids: readonly string[], bundleId: string): boolean {
  const id = bundleId.toLowerCase();
  return ids.some((each) => id === each.toLowerCase() || id.startsWith(`${each.toLowerCase()}.`));
}

/** Infinitary in any flavor or older name, with every helper under its id. */
export function isInfinitaryApp(bundleId: string): boolean {
  return isOneOf(INFINITARY_APPS, bundleId);
}

/** Why an app is never used, or undefined when the person's yes decides. */
// i18n-exempt: a refusal the crewmate's command reads, served to a model in English
export function refusedApp(bundleId: string): string | undefined {
  if (isInfinitaryApp(bundleId)) return "Infinitary's own windows are never read or used.";
  if (isOneOf(SYSTEM_QUESTIONS, bundleId))
    return "macOS's own permission and password questions are the person's to answer.";
  if (isOneOf(LOCK_SCREEN, bundleId)) return "The lock screen is never used.";
  if (isOneOf(PASSWORD_MANAGERS, bundleId))
    return "A password manager is never read or used: what it shows is the person's alone.";
  return undefined;
}

/** The bundle ids every tool is told to leave alone. */
export const EXCLUDED_APPS: readonly string[] = [
  ...Object.values(APP_IDENTITIES).flatMap(({ bundleId }) => [
    bundleId,
    `${bundleId}.dev`,
    `${bundleId}.helper`,
    `${bundleId}.dev.helper`,
  ]),
  ...SYSTEM_QUESTIONS,
  ...LOCK_SCREEN,
  ...PASSWORD_MANAGERS,
];

const MODIFIERS: Readonly<Record<string, string>> = {
  cmd: "cmd",
  command: "cmd",
  meta: "cmd",
  shift: "shift",
  opt: "option",
  option: "option",
  alt: "option",
  ctrl: "ctrl",
  control: "ctrl",
};
const KEYS = new Set([
  ...["return", "tab", "escape", "space", "delete", "forwarddelete", "home", "end"],
  ...["pageup", "pagedown", "up", "down", "left", "right"],
  ...Array.from({ length: 12 }, (_, at) => `f${at + 1}`),
]);
const KEY_NAMES: Readonly<Record<string, string>> = {
  enter: "return",
  esc: "escape",
  backspace: "delete",
  " ": "space",
};

export type Keys = { key: string; modifiers: string[] };

/** A shortcut such as `cmd+shift+s`, or undefined when it names no key this reads. */
export function readKeys(text: string): Keys | undefined {
  const parts = text
    .trim()
    .toLowerCase()
    .split("+")
    .map((part) => part.trim());
  const last = parts.pop() ?? "";
  const key = KEY_NAMES[last] ?? last;
  // One printable character, or a key with a name.
  if (!KEYS.has(key) && !/^[!-~]$/.test(key)) return undefined;
  const modifiers: string[] = [];
  for (const part of parts) {
    const modifier = MODIFIERS[part];
    if (!modifier) return undefined;
    if (!modifiers.includes(modifier)) modifiers.push(modifier);
  }
  return { key, modifiers };
}

/**
 * Why a shortcut is never pressed: it reads the clipboard, pictures the
 * screen, or leaves the app for another one or for the system.
 */
// i18n-exempt: a refusal the crewmate's command reads, served to a model in English
export function refusedKeys({ key, modifiers }: Keys): string | undefined {
  const cmd = modifiers.includes("cmd");
  const ctrl = modifiers.includes("ctrl");
  const shift = modifiers.includes("shift");
  const option = modifiers.includes("option");
  if (cmd && key === "v")
    return "Pasting would read the person's clipboard. Put the words in with fill or type.";
  if (cmd && shift && ["3", "4", "5", "6", "#", "$", "%", "^"].includes(key))
    return "That shortcut pictures the screen. Use screenshot, which takes the app's window alone.";
  if (
    (cmd && ["tab", "space"].includes(key)) ||
    (ctrl && ["up", "down", "left", "right", "space"].includes(key)) ||
    (ctrl && /^(?:f\d+|[1-9])$/.test(key)) ||
    (cmd && option && ["escape", "d", "space", "f5"].includes(key)) ||
    (cmd && ctrl && key === "q") ||
    (cmd && shift && key === "q") ||
    ["f3", "f4", "f11", "f12"].includes(key)
  )
    return "That shortcut belongs to macOS, not to the app.";
  return undefined;
}

/**
 * Paste as macOS writes it in each of its languages, and as browsers and
 * office apps do where they say it another way.
 */
// i18n-exempt: words read from other apps' menus
const PASTE_WORDS = [
  ...["paste", "coller", "einsetzen", "einfügen", "incolla", "pegar", "colar", "plak", "plakken"],
  ...[
    "klistra in",
    "sæt ind",
    "indsæt",
    "lim inn",
    "sijoita",
    "liitä",
    "wklej",
    "vložit",
    "vložiť",
  ],
  ...["beillesztés", "lipiți", "lipire", "zalijepi", "prilepi", "enganxa", "yapıştır", "dán"],
  ...["tempel", "tampal", "επικόλληση", "вставить", "вставити", "הדבק", "הדבקה", "لصق"],
  ...["पेस्ट", "วาง", "粘贴", "貼上", "ペースト", "貼り付け", "붙여넣"],
];
/** Scripts that write words with no space between them, where a paste word may go straight on. */
const UNSPACED = /^[\p{scx=Thai}\p{scx=Han}\p{scx=Kana}\p{scx=Hang}]/u;

/**
 * An app menu's own Paste reads the clipboard as its shortcut does, and so
 * does an item of a Paste submenu. The first name is the menu itself, which
 * in some languages is the word for Insert and pastes nothing.
 */
export function pastes(path: readonly string[]): boolean {
  return path.slice(path.length > 1 ? 1 : 0).some((name) => {
    const said = name.normalize("NFC").trim().toLowerCase();
    return PASTE_WORDS.some(
      (word) =>
        said.startsWith(word) &&
        (UNSPACED.test(word) || !/^[\p{L}\p{M}]/u.test(said.slice(word.length))),
    );
  });
}

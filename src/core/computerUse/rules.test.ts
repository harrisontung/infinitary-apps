import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { appOfProgram, appsIn, isInsideApp } from "./macApps";
import { EXCLUDED_APPS, pastes, readKeys, refusedApp, refusedKeys } from "./rules";

it("refuses Infinitary in every flavor and name, its helpers included, and no app that only sounds alike", () => {
  for (const id of [
    "com.getinfinitary.infinitary",
    "com.getinfinitary.infinitary.dev",
    "COM.getinfinitary.Infinitary.helper",
    "com.kunchenguid.firstmate3000",
  ])
    expect(refusedApp(id), id).toContain("Infinitary");
  expect(refusedApp("com.getinfinitary.infinitaryother")).toBeUndefined();
  expect(refusedApp("com.apple.TextEdit")).toBeUndefined();
});

it("hands a tool every app it refuses by name, and refuses every app it hands over", () => {
  for (const id of [
    "com.apple.UserNotificationCenter",
    "com.apple.authorizationhost",
    "com.apple.LocalAuthentication.UIAgent",
    "com.apple.LocalAuthentication.UIHost",
    "com.apple.coreauthui",
    "com.apple.security.authorizationhost",
    "com.outercorner.secrets",
    "com.outercorner.secrets4",
    "com.apple.CoreLocationAgent",
    "com.apple.ScreenSaver.Engine",
    "com.apple.Passwords",
  ])
    expect(EXCLUDED_APPS, id).toContain(id);
  for (const id of EXCLUDED_APPS) expect(refusedApp(id), id).toBeDefined();
  expect(refusedApp("com.1password.1password")).toContain("password manager");
});

it.each([
  ["cmd+s", { key: "s", modifiers: ["cmd"] }, false],
  ["Enter", { key: "return", modifiers: [] }, false],
  ["cmd+V", { key: "v", modifiers: ["cmd"] }, true],
  ["command+shift+option+v", { key: "v", modifiers: ["cmd", "shift", "option"] }, true],
  ["shift+cmd+5", { key: "5", modifiers: ["shift", "cmd"] }, true],
  ["cmd+tab", { key: "tab", modifiers: ["cmd"] }, true],
  ["ctrl+cmd+q", { key: "q", modifiers: ["ctrl", "cmd"] }, true],
  ["ctrl+a", { key: "a", modifiers: ["ctrl"] }, false],
])("reads %s", (text, keys, refused) => {
  expect(readKeys(text)).toEqual(keys);
  expect(refusedKeys(keys) !== undefined).toBe(refused);
});

it("reads no key from words, and a menu's Paste as the clipboard", () => {
  for (const text of ["", "cmd", "hyper+s", "save it"]) expect(readKeys(text)).toBeUndefined();
  for (const path of [
    ["Edit", "Paste and Match Style"],
    ["Edit", "Paste Special", "Values"],
    ["Bearbeiten", "Einsetzen"],
    ["Édition", "Coller et adapter le style"],
    ["編集", "ペーストしてスタイルを合わせる"],
    ["编辑", "粘贴并匹配样式"],
    ["Правка", "Вставить и\u00a0согласовать стиль"],
    ["Düzen", "Yapıştır"],
  ])
    expect(pastes(path), path.join(" > ")).toBe(true);
  for (const path of [
    ["Edit", "Pasteboard Options"],
    ["Paste", "Settings…"],
    ["Einfügen", "Bild"],
  ])
    expect(pastes(path), path.join(" > ")).toBe(false);
});

it("knows an app by the file its program runs, never by one of its helpers", () => {
  const app = "/Applications/My Notes.app";
  expect(appOfProgram(`${app}/Contents/MacOS/My Notes`)).toBe(app);
  expect(
    appOfProgram(`${app}/Contents/Frameworks/Helper.xpc/Contents/MacOS/Helper`),
  ).toBeUndefined();
});

it("finds an app one folder down, and none inside another app or further down", async () => {
  const dir = scratchDir("inf-mac-apps-");
  for (const path of [
    "Notes.app/Contents/Updater.app",
    "Maker Suite/Draw.app/Contents/Helper.app",
    "Maker Suite/Extras/Old.app",
  ])
    mkdirSync(join(dir, path), { recursive: true });
  expect((await appsIn(dir)).sort()).toEqual([
    join(dir, "Maker Suite/Draw.app"),
    join(dir, "Notes.app"),
  ]);
  expect(isInsideApp("/Applications/Notes.app/Contents/Updater.app")).toBe(true);
  expect(isInsideApp("/Applications/Notes.app")).toBe(false);
});

import { expect, it } from "vitest";
import { storeInstallLine } from "./linuxStoreInstall";

// The approved plan for a computer reached only from a phone: where no secret store exists, the
// phone says what to install with the exact line for that system, and never a guessed one.
it.each([
  [
    'NAME="Ubuntu"\nVERSION_ID="24.04"\nID=ubuntu\nID_LIKE=debian',
    "sudo apt install gnome-keyring libsecret-1-0",
  ],
  ["ID=debian", "sudo apt install gnome-keyring libsecret-1-0"],
  ['ID=linuxmint\nID_LIKE="ubuntu debian"', "sudo apt install gnome-keyring libsecret-1-0"],
  ["ID=fedora", "sudo dnf install gnome-keyring libsecret"],
  ['ID="rocky"\nID_LIKE="rhel centos fedora"', "sudo dnf install gnome-keyring libsecret"],
  ["ID=arch", "sudo pacman -S gnome-keyring libsecret"],
  [
    'ID="opensuse-tumbleweed"\nID_LIKE="opensuse suse"',
    "sudo zypper install gnome-keyring libsecret-1-0",
  ],
  ["ID=nixos", undefined],
  ["", undefined],
])("names the install line for %j", (release, line) => {
  expect(storeInstallLine(release)).toBe(line);
});

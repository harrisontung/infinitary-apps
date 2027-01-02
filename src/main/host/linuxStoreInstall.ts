import { readFile } from "node:fs/promises";

/**
 * The exact line that installs GNOME Keyring on this Linux system, with the
 * library Infinitary reads it through (docs/secrets.md, "From a phone"), by
 * the names in /etc/os-release. A system it does not know gets no line: a
 * wrong one would send the person down a dead end.
 */
export function storeInstallLine(release: string): string | undefined {
  const field = (name: string) =>
    new RegExp(`^${name}=["']?([^"'\\n]+)["']?$`, "m").exec(release)?.[1]?.toLowerCase();
  const names = [field("ID"), ...(field("ID_LIKE")?.split(/\s+/) ?? [])];
  for (const name of names) {
    if (name === "debian" || name === "ubuntu")
      return "sudo apt install gnome-keyring libsecret-1-0";
    if (name === "fedora" || name === "rhel") return "sudo dnf install gnome-keyring libsecret";
    if (name === "arch") return "sudo pacman -S gnome-keyring libsecret";
    if (name === "suse" || name === "opensuse")
      return "sudo zypper install gnome-keyring libsecret-1-0";
  }
  return undefined;
}

/** `loaded`: whether this start found the store's library; without it only the next start can. */
export async function linuxStoreInstall(loaded: boolean) {
  const release = await readFile("/etc/os-release", "utf8").catch(() => "");
  const install = storeInstallLine(release);
  return { ...(install ? { install } : {}), ...(loaded ? {} : { installRestarts: true }) };
}

import { KEY_TEXT_PATTERN } from "@shared/devices";
import {
  LINUX_INSTALLERS,
  type LinuxInstaller,
  type LinuxInstalls,
  type RemoteLoginReach,
  type RemoteLoginRefusal,
} from "@shared/remoteLogin";
import type { BuildFlavor } from "@shared/userDataFolders";
import type { AddressSignIn } from "./addressSignIn";
import { asDeviceName } from "./computerName";
import { farFolderArgs, LOOK } from "./farSystems";
import { runSsh, SSH_FAILED } from "./ssh";
import { type PasswordMethod, passwordMethods } from "./sshPassword";
import { sshRefusal } from "./sshRefusal";
import type { SudoRight } from "./ubuntuPackage";

/**
 * One look at another computer over SSH (`LOOK`), which adding a computer
 * that runs work (`./remoteLogin.ts`) and setting a first mate up there
 * (`./homeSetUp.ts`) both take before they change anything.
 */

/**
 * What one look at the other Mac found (`LOOK`): with `joined`, the pin of
 * the Firstmate that user runs work for and the id it gave it, when its
 * grant says them.
 */
export type Look = {
  os: string;
  /** What `uname -m` answered there. */
  arch?: string;
  /** What its work lacks there (`LINUX_NEEDS`), as the look names it, each once. */
  needs: string[];
  /** How it names what it installs there, which the refusal for `needs` says. */
  installs: LinuxInstalls;
  /** The copy it gets could not keep Chromium's sandbox on there. */
  sandboxOff: boolean;
  /** `/etc/os-release` ID, when the look could read one. */
  distro?: string;
  /** `/etc/os-release` VERSION_ID. */
  release?: string;
  /** The installed Ubuntu package's version, or empty when none is installed. */
  pkg?: string;
  /** Whether that account may install software. */
  sudo?: SudoRight;
  user?: string;
  uid?: number;
  name?: string;
  joined?: boolean;
  keptAppImage?: boolean;
  home?: string;
  device?: string;
  /**
   * With no grant kept for its work there, the home and id of the grant its
   * window keeps, when that window joined a Firstmate as a Mac.
   */
  windowHome?: string;
  windowDevice?: string;
  /** What it read at the path this Mac left its token at, when it could read one. */
  here?: string;
  /** systemd runs there, on Linux (docs/run.md, "Starting at boot"). */
  systemd?: boolean;
};

/** What a look answers: what it found, or why it could not look. */
export type LookAnswer =
  | Look
  | { refusal: RemoteLoginRefusal; methods?: PasswordMethod[] | null; reach?: RemoteLoginReach };

const LOOK_TIMEOUT_MS = 90_000;

/**
 * One look at the other Mac, reading what is at `here` there; nothing is
 * written there. A refused key says which password methods that Mac
 * offered (`passwordMethods`).
 */
export async function lookThere(
  signIn: Pick<AddressSignIn, "sshFor" | "refusedOver">,
  address: string,
  here: string,
  at: { flavor: BuildFlavor; timeoutMs?: number },
): Promise<LookAnswer> {
  const ran = await runSsh({
    ...signIn.sshFor(address),
    command: ["/bin/sh", "-c", LOOK, "firstmate", ...farFolderArgs(at.flavor), here],
    timeoutMs: at.timeoutMs ?? LOOK_TIMEOUT_MS,
  });
  if (ran.code === SSH_FAILED) {
    const refusal = sshRefusal(ran.stderr);
    if (refusal === "key-refused") return { refusal, methods: passwordMethods(ran.stderr) };
    return signIn.refusedOver(address, refusal);
  }
  const said = new Map<string, string>();
  const needs: string[] = [];
  for (const line of ran.stdout.split("\n")) {
    const match = /^infinitary:([a-z0-9]+)=(.*)$/.exec(line.trim());
    // A library says its need once for each of its libraries there is none of.
    if (match?.[1] === "needs") {
      const need = match[2] ?? "";
      if (/^[a-z]{1,16}$/.test(need) && !needs.includes(need) && needs.length < 16)
        needs.push(need);
    } else if (match?.[1] && !said.has(match[1])) said.set(match[1], match[2] ?? "");
  }
  const os = said.get("os");
  if (ran.code !== 0 || os === undefined) return { refusal: "failed" };
  const uid = Number(said.get("uid"));
  const name = asDeviceName(said.get("name") ?? "");
  const home = said.get("home");
  const device = said.get("device");
  const windowHome = said.get("windowhome");
  const windowDevice = said.get("windowdevice");
  const read = said.get("here");
  const arch = said.get("arch");
  return {
    os,
    ...(arch ? { arch } : {}),
    needs,
    installs: {
      ...installerField(said.get("installer")),
      ...(said.get("t64") === "yes" ? { t64: true } : {}),
    },
    sandboxOff: said.get("sandbox") === "off",
    ...tokenField("distro", said.get("distro"), /^[a-z0-9._-]{1,32}$/),
    ...tokenField("release", said.get("release"), /^[0-9.]{1,16}$/),
    ...(pkgField(said.get("pkg")) ? { pkg: pkgField(said.get("pkg")) } : { pkg: "" }),
    ...sudoField(said.get("sudo")),
    ...(said.get("user") ? { user: said.get("user") } : {}),
    ...(Number.isInteger(uid) ? { uid } : {}),
    ...(name ? { name } : {}),
    joined: said.get("joined") === "yes",
    keptAppImage: said.get("keptappimage") === "yes",
    ...(home && KEY_TEXT_PATTERN.test(home) ? { home } : {}),
    ...(device && device.length <= 64 ? { device } : {}),
    ...(windowHome && KEY_TEXT_PATTERN.test(windowHome) ? { windowHome } : {}),
    ...(windowDevice && windowDevice.length <= 64 ? { windowDevice } : {}),
    ...(read ? { here: read } : {}),
    ...(said.get("systemd") === "yes" ? { systemd: true } : {}),
  };
}

function tokenField(
  key: "distro" | "release",
  value: string | undefined,
  pattern: RegExp,
): { distro?: string; release?: string } {
  return value && pattern.test(value) ? { [key]: value } : {};
}

function installerField(value: string | undefined): { installer?: LinuxInstaller } {
  return (LINUX_INSTALLERS as readonly string[]).includes(value ?? "")
    ? { installer: value as LinuxInstaller }
    : {};
}

function pkgField(value: string | undefined): string {
  return value && /^[A-Za-z0-9.+:~_-]{1,64}$/.test(value) ? value : "";
}

function sudoField(value: string | undefined): { sudo?: SudoRight } {
  return value === "free" || value === "password" || value === "no" ? { sudo: value } : {};
}

import { absentKeychain, type HostCapabilities } from "@core/host";
import { standInDnsSd } from "./dnsSdStandIn";
import { phonePreviewDrawer } from "./phoneShareCard";

/** What one part's home starts with beyond every other part's. */
export type PhoneHomeStarts = {
  /** INF-3563: accounts, projects, usage and automations, for the Settings pages part. */
  settings?: boolean;
  /** INF-5265: the name a second computer beside it gives itself (tests/helpers/phoneSecondHome.ts). */
  name?: string;
  launch?: boolean;
  /** A live voice model picked (tests/helpers/phoneCall.ts). */
  call?: boolean;
  /** The real command process, without which no crewmate is given a browser (tests/helpers/phoneBrowser.ts). */
  browser?: boolean;
  /** A Linux server with no screen and no secret store yet (`tests/helpers/phoneKeyring.ts`). */
  keyring?: boolean;
  /** No subscription connected yet, and stand-in providers to connect (tests/helpers/phoneSignIns.ts). */
  subscriptions?: boolean;
};

/**
 * What a phone test home's core reads from its process, set before the core starts: the connection's
 * loopback port and a dns-sd stand-in that finds no Mac nearby.
 */
export function setPhoneHomeEnv(port: number): void {
  process.env.INFINITARY_CONNECTION_LOOPBACK_PORT = String(port);
  process.env.INFINITARY_DNS_SD = standInDnsSd([]);
}

/** What a phone test home's computer answers in place of this computer's own screen, sign-ins, voice and disks. */
export const phoneHomeStandIns = {
  openExternal: async () => {
    throw new Error("The phone test home never opens an external page");
  },
  notifications: { supported: () => false, focused: () => false, show: () => {} },
  presence: { getStartAtLogin: () => false, setStartAtLogin: () => {}, setShowInDock: () => {} },
  voice: { modelReady: async () => false, ensureModel: async () => {} },
  keychain: absentKeychain,
  linkPreview: phonePreviewDrawer,
  // INF-9469: keep the phone test home off the host disk so a filling CI disk never raises a warning.
  diskDiscovery: async (paths) => new Map(paths.map((path) => [path, null])),
} satisfies Partial<HostCapabilities>;

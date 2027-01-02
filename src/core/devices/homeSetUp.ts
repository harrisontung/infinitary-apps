import type { HomeAtAnswer, HomeAtOptions } from "@shared/homeAt";
import { parseRemoteLoginAddress } from "@shared/remoteLogin";
import type { BuildFlavor } from "@shared/userDataFolders";
import type { AddressSignIn, SignInTrust } from "./addressSignIn";
import type { FarBuilds } from "./farBuilds";
import { lookThere } from "./farLook";
import { type HomeReach, homeAt } from "./homeAt";
import type { LocalityChallenge } from "./locality";
import { UbuntuInstaller } from "./remoteLoginUbuntu";
import { type DeviceSetupEvent, setupSteps } from "./setupSteps";

export type HomeSetUpOptions = {
  signIn: AddressSignIn;
  trust: SignInTrust;
  ownUid?: number | undefined;
  builds: FarBuilds;
  ubuntu: Pick<UbuntuInstaller, "installUbuntu">;
  flavor: BuildFlavor;
  emit: (event: DeviceSetupEvent) => void;
  once: HomeReach["once"];
  underWay: (key: string) => boolean;
  here?: (() => LocalityChallenge) | undefined;
  self?: (() => string) | undefined;
  connectionPort?: number | undefined;
  lookTimeoutMs?: number | undefined;
  sendTimeoutMs?: number | undefined;
  copyEveryMs?: number | undefined;
};

/**
 * Setting a first mate up on another computer over SSH (`homeAt`), for
 * whichever part of this app may sign in from here: this computer's own
 * first mate (`RemoteLogin`), or the shell of a computer that has none
 * (`shellHomeSetUp`).
 */
export class HomeSetUp {
  /** Setups the person cancelled, by address, until they stop. */
  private readonly cancels = new Set<string>();

  constructor(private readonly options: HomeSetUpOptions) {}

  /**
   * One step each call, as Join by its address asks, the first five of
   * seven (./homeAt.ts).
   */
  homeAt(text: string, options: HomeAtOptions = {}): Promise<HomeAtAnswer> {
    const { signIn, trust } = this.options;
    return homeAt(
      {
        options: {
          pairing: {
            ownUid: this.options.ownUid,
            rememberedHost: (address) => trust.rememberedHost(address),
            rememberHost: (address, key) => trust.rememberHost(address, key),
            ownKeyPlacedIn: (address) => trust.ownKeyPlacedIn(address),
            ownKeyPlacedAt: (address) => trust.ownKeyPlacedAt(address),
          },
          here: this.options.here,
          self: this.options.self,
          connectionPort: this.options.connectionPort,
          lookTimeoutMs: this.options.lookTimeoutMs,
          sendTimeoutMs: this.options.sendTimeoutMs,
          copyEveryMs: this.options.copyEveryMs,
        },
        builds: this.options.builds,
        cancels: this.cancels,
        confirmHost: (address, confirm) => signIn.confirmHost(address, confirm),
        look: (address, here) =>
          lookThere(signIn, address, here, {
            flavor: this.options.flavor,
            timeoutMs: this.options.lookTimeoutMs,
          }),
        withPassword: (address, password, step, attempt) =>
          signIn.withPassword(address, password, step, attempt),
        refusedOver: (address, refusal, sending) => signIn.refusedOver(address, refusal, sending),
        installUbuntu: (look, at) => this.options.ubuntu.installUbuntu(look, at),
        askLink: (address) => signIn.askLink(address),
        sshFor: (address) => signIn.sshFor(address),
        stepper: (address) => setupSteps(this.options.emit, address, "add"),
        once: this.options.once,
      },
      text,
      options,
    );
  }

  /** Cancel: the setup at `text` stops at its next step. */
  cancelHomeAt(text: string): void {
    const address = parseRemoteLoginAddress(text);
    if (address && this.options.underWay(address)) this.cancels.add(address);
  }
}

/** The same setup for a computer with no first mate of its own, signed in with the shell's own yeses and key. */
export function shellHomeSetUp(options: {
  signIn: AddressSignIn;
  builds: FarBuilds;
  flavor: BuildFlavor;
  version: string;
  emit: (event: DeviceSetupEvent) => void;
  connectionPort?: number | undefined;
}): HomeSetUp {
  const { signIn, builds } = options;
  const underWay = new Set<string>();
  return new HomeSetUp({
    ...options,
    trust: signIn.trust,
    ownUid: process.getuid?.(),
    ubuntu: new UbuntuInstaller({
      options: { version: options.version },
      builds,
      sshFor: (address) => signIn.sshFor(address),
      refusedOver: (address, refusal, sending) => signIn.refusedOver(address, refusal, sending),
    }),
    underWay: (key) => underWay.has(key),
    once: async (key, run) => {
      // i18n-exempt: one setup runs at a time here, so nobody reads it
      if (underWay.has(key)) throw new Error(`${key} is being set up already.`);
      underWay.add(key);
      try {
        return await run();
      } finally {
        underWay.delete(key);
      }
    },
  });
}

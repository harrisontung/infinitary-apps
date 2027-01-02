import type { HomeSetUp } from "@core/devices/homeSetUp";
import type { HostNotifications } from "@core/host";
import type { HomeAtOptions } from "@shared/homeAt";
import * as m from "@shared/i18n/messages.generated";
import type { PushChannel } from "@shared/ipc";
import type { JoinAtOptions, LinkAtAnswer } from "@shared/joinByAddress";
import { type SetUpEngine, SetUpRuns } from "./setUpRun";
import type { ShellJoins } from "./shellJoin";
import type { BesideMode, HomeMode, ShellOptions, ViewMode } from "./shellOptions";

/** What setting a first mate up elsewhere reads and changes of the shell it belongs to (`Shell`). */
export type ShellSetUpHost = {
  readonly mode: HomeMode | ViewMode | BesideMode | null;
  joins: ShellJoins;
  remoteOff: () => boolean;
  nameOfHome: (pin: string, own: boolean) => string | null;
  broadcast: (channel: PushChannel, payload: unknown) => void;
  notifications: HostNotifications;
  show: (id: string) => Promise<boolean>;
};

type SignsIn = Pick<SetUpEngine, "homeAt" | "cancelHomeAt"> & {
  linkAt: (address: string, options: JoinAtOptions) => Promise<LinkAtAnswer>;
};

/**
 * The shell's one setup of a first mate on another computer
 * (docs/first-launch.md, "Setting it up from here"): SSH runs from this
 * computer whichever first mate the window shows - over this computer's own
 * first mate, the command's first mate beside it, or the shell's own sign-in
 * where it has none - and the join keeps what the window shows.
 */
export class ShellSetUp {
  readonly runs: SetUpRuns;
  /** The shell's own setup, for a computer with no first mate of its own. */
  private own: Pick<HomeSetUp, "homeAt" | "cancelHomeAt"> | null = null;

  constructor(
    private readonly options: ShellOptions,
    private readonly host: ShellSetUpHost,
  ) {
    this.runs = new SetUpRuns({
      engine: () => this.engine(),
      nameOfHome: (pin, own) => host.nameOfHome(pin, own),
      changed: (run) => host.broadcast("inf:devices:set-up", run),
      focused: () => host.notifications.focused(),
      ready: ({ firstMate, name }) => {
        if (!host.notifications.supported()) return;
        host.notifications.show({
          title: m.devicesHomeReady({ computer: name }),
          body: m.devicesHomeReadySay(),
          opening: () => host.show(firstMate),
        });
      },
    });
  }

  /** Whether one can be set up from here now. */
  offered(): boolean {
    return this.signsIn() !== null;
  }

  private signsIn(): SignsIn | null {
    const { mode } = this.host;
    if (!mode || this.options.headless || this.host.remoteOff()) return null;
    if (mode.kind === "home") {
      const login = mode.core.services.remoteLogin;
      return {
        homeAt: (address, options) => login.homeAt(address, options),
        cancelHomeAt: (address) => login.cancelHomeAt(address),
        linkAt: (address, options) => login.linkAt(address, options),
      };
    }
    if (mode.kind === "beside") {
      const { beside } = mode;
      if (!beside.setsUp()) return null;
      return {
        homeAt: (address, options) => beside.homeAt(address, options),
        cancelHomeAt: (address) => beside.cancelHomeAt(address),
        linkAt: (address, options) => beside.linkAt(address, options),
      };
    }
    const { setUp, signIn } = this.options;
    if (!setUp || !signIn) return null;
    const here = () => {
      this.own ??= setUp((event) => this.runs.heard(event));
      return this.own;
    };
    return {
      homeAt: (address: string, options: HomeAtOptions) => here().homeAt(address, options),
      cancelHomeAt: (address) => here().cancelHomeAt(address),
      linkAt: (address, options) => signIn().linkAt(address, options, null),
    };
  }

  /** What signs in from here for one run, with the link it is given held until the join. */
  private engine(): SetUpEngine | null {
    const from = this.signsIn();
    if (!from) return null;
    const signal = this.options.policy?.remoteAccessSignal(["computer-windows"]);
    let held: { link: string; host: string | null } | null = null;
    return {
      homeAt: (address, options) => from.homeAt(address, options),
      cancelHomeAt: (address) => from.cancelHomeAt(address),
      ask: async (address) => {
        held = null;
        const answer = await from.linkAt(address, { reach: true, finds: true });
        if (signal?.aborted) return { refused: "failed" };
        if ("refused" in answer) {
          const { home, own, ...refused } = answer;
          const worksFor = home ? this.host.nameOfHome(home, own === true) : null;
          return { ...refused, ...(worksFor ? { worksFor } : {}) };
        }
        if (!("link" in answer)) return answer;
        held = answer;
        return { asks: "join", runsWork: false, alsoPrivate: false };
      },
      join: async () => {
        const link = held;
        held = null;
        if (!link) return { ok: false, refused: "other" };
        return this.host.joins.joinSetUp(link.link, link.host, signal);
      },
    };
  }
}

import { type DeviceView, deviceLabel } from "@shared/devices";
import type { FmEvent } from "@shared/events";
import { FACT_GAP } from "@shared/factGap";
import * as m from "@shared/i18n/messages.generated";
import {
  type LinuxInstalls,
  type LocalYesUpdateState,
  type RemoteLoginCopy,
  type RemoteLoginDoing,
  type RemoteLoginLine,
  type RemoteLoginReach,
  type RemoteLoginRefusal,
  type RemoteLoginStage,
  remoteLoginLineFacts,
  remoteLoginSaid,
} from "@shared/remoteLogin";
import { RemoteLoginRefusedError } from "./addressSignIn";
import type { SshResult } from "./ssh";

/** One step of an operation over Remote Login, as the feed says it. */
export type DeviceSetupEvent = Extract<FmEvent, { type: "device_setup" }>;

/** What a step's feed line carries beside its words, as `device_setup` types it. */
export type StepFacts = {
  name?: string;
  deviceId?: string;
  copy?: RemoteLoginCopy;
  run?: { id: string };
};

/**
 * One operation's steps in the feed. `stillNeeded` runs before a refusal
 * or a stop is said, to let an update go that nothing there needs any
 * more, until its installer or restart starts there (`installing`): what
 * either answers is said whatever the computer runs now.
 */
export function setupSteps(
  emitEvent: (event: DeviceSetupEvent) => void,
  address: string,
  doing: RemoteLoginDoing,
  device?: DeviceView,
  stillNeeded?: () => void,
) {
  let installing = false;
  const unneeded = () => {
    if (!installing) stillNeeded?.();
  };
  const emit = (
    stage: RemoteLoginStage,
    line: RemoteLoginLine,
    tone: "info" | "warn",
    extra: StepFacts = {},
  ) =>
    emitEvent({
      type: "device_setup",
      address,
      doing,
      stage,
      ...remoteLoginLineFacts(line),
      tone,
      ...(device ? { name: deviceLabel(device), deviceId: device.id } : {}),
      ...extra,
    });
  type At = {
    name?: string;
    missing?: string[];
    installs?: LinuxInstalls;
    reach?: RemoteLoginReach;
  };
  const lines = (refusal: RemoteLoginRefusal, at: At) =>
    remoteLoginSaid.refused(refusal, {
      address,
      doing,
      name: at.name ?? (device ? deviceLabel(device) : undefined),
      missing: at.missing,
      installs: at.installs,
      reach: at.reach,
    });
  const policyWarning = (name?: string) => {
    unneeded();
    const said = [
      `${m.settingsPolicyHeading()}${FACT_GAP}${m.settingsPolicyRemote()}`,
      m.settingsPolicyRemoteOff(),
    ] as const;
    for (const line of said) emit("refused", line, "warn", name ? { name } : {});
    return said;
  };
  return {
    say: (stage: RemoteLoginStage, line: RemoteLoginLine, extra: StepFacts = {}) =>
      emit(stage, line, "info", extra),
    /** Lines that finish the step but say what is still wrong there. */
    caution: (
      said: readonly RemoteLoginLine[],
      extra: { name?: string; deviceId?: string } = {},
    ) => {
      for (const line of said) emit("done", line, "warn", extra);
    },
    installing: () => {
      installing = true;
    },
    policyStable: (name: string, version: string): never => {
      unneeded();
      const said = remoteLoginSaid.policyStable(name, version);
      for (const line of said) emit("refused", line, "warn", { name });
      throw new RemoteLoginRefusedError("failed", said);
    },
    /** The person at that computer has not allowed this update (docs/managed-policy.md). */
    localYes: (name: string, state: LocalYesUpdateState): never => {
      unneeded();
      const said = remoteLoginSaid.localYes(name, state);
      for (const line of said) emit("refused", line, "warn", { name });
      throw new RemoteLoginRefusedError("failed", said);
    },
    /** Its AppImage could not mount there: FUSE holds as many mounts as it allows (#775). */
    mountLimit: (name: string): never => {
      unneeded();
      const said = remoteLoginSaid.mountLimit(name);
      for (const line of said) emit("refused", line, "warn", { name });
      throw new RemoteLoginRefusedError("failed", said);
    },
    packageAddressRefused: (): never => {
      unneeded();
      const said = remoteLoginSaid.packageAddressRefused(device ? deviceLabel(device) : address);
      for (const line of said) emit("refused", line, "warn");
      throw new RemoteLoginRefusedError("failed", said);
    },
    policyWarning,
    policyRefused: (name?: string): never => {
      throw new RemoteLoginRefusedError("failed", policyWarning(name));
    },
    uncertain: (name: string): never => {
      const said = remoteLoginSaid.uncertain(name);
      for (const line of said) emit("refused", line, "warn", { name });
      throw new RemoteLoginRefusedError("failed", said, undefined, true);
    },
    stopped: (name: string, why: NonNullable<SshResult["stopped"]>): never => {
      unneeded();
      const said = remoteLoginSaid.stopped(name, doing, why);
      for (const line of said) emit("refused", line, "warn", { name });
      throw new RemoteLoginRefusedError("failed", said);
    },
    warn: (refusal: RemoteLoginRefusal) => {
      unneeded();
      for (const line of lines(refusal, {})) emit("refused", line, "warn");
    },
    refuse: (refusal: RemoteLoginRefusal, at: At = {}): never => {
      unneeded();
      const said = lines(refusal, at);
      for (const line of said) emit("refused", line, "warn", at.name ? { name: at.name } : {});
      throw new RemoteLoginRefusedError(refusal, said, undefined, false, at.reach);
    },
  };
}

export type SetupSteps = ReturnType<typeof setupSteps>;

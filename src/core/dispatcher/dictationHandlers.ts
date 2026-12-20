import { settingFrom } from "@shared/envSettings";
import {
  type CoreInvokeChannel,
  type InvokeRequest,
  type InvokeResponse,
  parseInvokeRequest,
} from "@shared/ipc";
import type { CoreEventSink } from "../events";
import type { HostCapabilities } from "../host";
import type { ComputerDictation } from "../storage/computerDictation";
import type { CoreHandlers } from "./catalogDispatch";

const channels = [
  "inf:settings:dictation:get",
  "inf:settings:dictation:set",
  "inf:voice:status",
  "inf:voice:ensure-model",
  "inf:voice:primed",
] as const satisfies readonly CoreInvokeChannel[];

type LocalChannel = (typeof channels)[number];
type LocalHandlers = Pick<CoreHandlers, LocalChannel>;

export function isDictationChannel(channel: CoreInvokeChannel): channel is LocalChannel {
  return channels.some((local) => local === channel);
}

/** The same local operations with or without a first mate running on this computer. */
export function dictationHandlers(
  local: ComputerDictation,
  voice: HostCapabilities["voice"],
  packaged: boolean,
  emit: CoreEventSink,
): LocalHandlers {
  return {
    "inf:voice:status": async () => ({
      modelReady:
        (!packaged && settingFrom(process.env, "VOICE_MODEL_READY") === "1") ||
        (await voice?.modelReady()) === true,
      firstUse: !local.primed,
    }),
    "inf:voice:ensure-model": async () => {
      if (!voice) throw new Error("Voice download is unavailable on this host.");
      await voice.ensureModel((progress) => emit("inf:voice:progress", progress));
      return { ok: true as const };
    },
    "inf:voice:primed": () => {
      local.prime();
      return { ok: true as const };
    },
    "inf:settings:dictation:get": () => local.choice,
    "inf:settings:dictation:set": (setting) => {
      local.set(setting);
      emit("inf:settings:dictation", local.choice);
      return local.choice;
    },
  };
}

/** A view has no local core dispatcher to check the renderer's request. */
export async function dispatchDictation<C extends LocalChannel>(
  handlers: LocalHandlers,
  channel: C,
  rawArgs: unknown[],
): Promise<InvokeResponse<C>> {
  const handler = handlers[channel] as (
    ...args: InvokeRequest<C>
  ) => InvokeResponse<C> | Promise<InvokeResponse<C>>;
  return handler(...parseInvokeRequest(channel, rawArgs));
}

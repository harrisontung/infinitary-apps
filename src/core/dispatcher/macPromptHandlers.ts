import type { CoreServices } from "../coreServices";
import type { CoreHandlers } from "./catalogDispatch";

export function macPromptHandlers(
  services: Pick<
    CoreServices,
    "devices" | "ownComputerName" | "nearbyMacs" | "privacyWatch" | "tasks"
  >,
): Pick<CoreHandlers, "inf:devices:mac-prompt" | "inf:devices:stop-command"> {
  return {
    "inf:devices:mac-prompt": async (taskId) => {
      const computer = services.devices.names.own() ?? services.ownComputerName;
      if (!taskId) return (await services.nearbyMacs.needsPermission()) ? { computer } : null;
      const token = services.privacyWatch?.waitingOn(taskId);
      return token && services.tasks.get(taskId)?.status === "active" ? { computer, token } : null;
    },
    "inf:devices:stop-command": (taskId, token) =>
      services.privacyWatch?.stopCommand(taskId, token) ?? false,
  };
}

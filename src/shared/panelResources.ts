import * as m from "./i18n/messages.generated.ts";
import type {
  PanelComputerResourceReading,
  PanelComputerResources,
} from "./personal/computerContracts.ts";
import type {
  ComputerResourceReading,
  ComputerResourcesView,
  ResourceNetwork,
} from "./resources.ts";

export const RESOURCE_DEMAND_RENEW_MS = 5_000;

/**
 * What a panel is given for `computers.resources`: installed memory, the one
 * figure, memory pressure, known disks, graphics and network use. The raw counts stay on the published reading and
 * never reach a panel, so a panel cannot compute its own RAM used.
 */
export function panelComputerResources(view: ComputerResourcesView): PanelComputerResources {
  return {
    computers: view.computers.map((computer) => ({
      computerId: computer.computerId,
      label: computer.label,
      reading: panelReading(computer.reading),
    })),
  };
}

function panelReading(reading: ComputerResourceReading): PanelComputerResourceReading {
  if (reading.status !== "fresh") return reading;
  const { graphics, memory, network } = reading.observation;
  const { memoryPressure } = memory;
  return {
    status: "fresh",
    ageMs: reading.ageMs,
    ...(reading.disks
      ? {
          disks: reading.disks.map(({ startup, name, freeBytes, totalBytes }) => ({
            name: startup ? m.devicesStartupDisk() : name,
            freeBytes,
            totalBytes,
          })),
        }
      : {}),
    ...(reading.memoryUsedBytes === undefined ? {} : { memoryUsedBytes: reading.memoryUsedBytes }),
    observation: {
      status: "sampled",
      epoch: reading.observation.epoch,
      sequence: reading.observation.sequence,
      sampleMs: reading.observation.sampleMs,
      cpu: {
        logicalCpus: reading.observation.cpu.logicalCpus,
        idleFraction: reading.observation.cpu.idleFraction,
      },
      memory: {
        totalBytes: memory.totalBytes,
        ...(memoryPressure === undefined ? {} : { memoryPressure }),
      },
      ...(graphics ? { graphics: { busyFraction: graphics.busyFraction } } : {}),
      ...(network ? { network: panelNetwork(network) } : {}),
    },
  };
}

/** A panel needs no name for the download, which only the message to its crewmate is counted by. */
function panelNetwork({ filledBy, ...use }: ResourceNetwork) {
  if (!filledBy) return use;
  const { download: _download, paced: _paced, ...named } = filledBy;
  return { ...use, filledBy: named };
}

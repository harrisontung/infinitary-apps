import type { ComputerResourcesView, LinkFilledBy } from "@shared/resources";
import type { TypedWake } from "../orchestrator/wakes";

const ONCE_PREFIX = "download-fills-link:";

export type LinkFacts = Omit<LinkFilledBy, "taskId" | "download"> & {
  kind: "download-fills-link";
  /** The computer whose link is full, as the captain names it. */
  label: string;
  /** Whether the computer says someone uses it; one that cannot tell counts as in use. */
  someoneUsing: boolean;
  /** The app moved the command its crewmate waited on to the background to deliver this. */
  moved?: true;
};

/**
 * Tells a task's crewmate, once per download, that the download has filled the
 * link of a computer someone uses (`fillsLink`). It only informs: the crewmate
 * alone knows whether the download can wait, and nothing here stops, pauses or
 * slows a program (the approved plan of INF-24956).
 */
export class LinkNotice {
  private readonly told = new Set<string>();

  constructor(
    private readonly options: {
      /** Whether the task is open or active, so a crewmate can hear it. */
      open: (taskId: string) => boolean;
      /** Whether the task's lane already took this once-name, across restarts. */
      woken: (taskId: string, once: string) => boolean;
      steer: (taskId: string, wake: TypedWake & { facts: LinkFacts }) => unknown;
    },
  ) {}

  observe(view: ComputerResourcesView): void {
    for (const { computerId, label, reading } of view.computers) {
      if (reading.status !== "fresh") continue;
      const { network, someoneUsing } = reading.observation;
      if (!network?.filledBy) continue;
      const { taskId, download, ...fills } = network.filledBy;
      const once = `${ONCE_PREFIX}${computerId ?? "home"}:${download}`;
      if (this.told.has(once) || !this.options.open(taskId)) continue;
      this.told.add(once);
      if (this.options.woken(taskId, once)) continue;
      this.options.steer(taskId, {
        facts: {
          kind: "download-fills-link",
          label,
          someoneUsing: someoneUsing === true,
          ...fills,
        },
        once,
      });
    }
  }
}

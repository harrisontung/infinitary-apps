/**
 * Physical-system observations, not task limits or available scheduling capacity.
 * A panel sees installed memory, the one memory-used figure, memory pressure, known disks, graphics and network use.
 * It does not see the raw counts, so it cannot compute its own RAM used.
 * Unknown never means zero usage. A missing figure is unknown, never zero.
 * Ages come from the home's receiver, not a computer's wall clock.
 * Live readings stay in memory and are not history.
 */
export type PanelComputerResourceReading =
  | {
      status: "fresh";
      ageMs: number;
      /** Bytes of installed memory counted as used. Absent means unknown, never zero. */
      memoryUsedBytes?: number;
      /** The localized startup disk name and working-copy disk names with their byte counts. A missing list or disk means unknown, never zero. */
      disks?: { name: string; freeBytes: number; totalBytes: number }[];
      observation: {
        status: "sampled";
        epoch: string;
        sequence: number;
        sampleMs: number;
        cpu: { logicalCpus: number; idleFraction: number };
        memory: {
          totalBytes: number;
          /** Absent when this reading did not carry a memory pressure level, as on Windows. */
          memoryPressure?: "normal" | "warning" | "critical";
        };
        /**
         * The share of the graphics chip in use, 0 to 1, which a Mac with an
         * Apple chip reads. Absent means unknown, never zero.
         */
        graphics?: { busyFraction: number };
        /**
         * How fast the computer receives and sends over its own network ports,
         * in bytes a second. Absent means unknown, never zero.
         */
        network?: {
          receivedBytesPerSecond: number;
          sentBytesPerSecond: number;
          /**
           * What a share of the link is measured against: what the computer
           * received while its link was full for a whole minute, and what it
           * receives now as a share of that, 0 to 1. Absent until that was
           * seen: nothing shows the link's speed, so its share is unknown.
           */
          link?: { bytesPerSecond: number; receivedShare: number };
          /**
           * The one task that fills the link of a computer someone uses: for a
           * whole minute it took at least half of what arrived, `part` from 0 to
           * 1, and answers came at least 100 ms late. Absent when no task does,
           * or nobody can tell, as on Windows for most downloads.
           */
          filledBy?: {
            taskId: string;
            receivedBytesPerSecond: number;
            part: number;
            lateMs: number;
            overMs: number;
          };
        };
      };
    }
  | {
      status: "unknown";
      reason:
        | "missing"
        | "stale"
        | "out-of-reach"
        | "unsupported"
        | "unavailable"
        | "invalid"
        | "timeout";
    };

/** computers.resources: the home (null) and each paired work computer. */
export type PanelComputerResources = {
  computers: {
    computerId: string | null;
    label: string;
    reading: PanelComputerResourceReading;
  }[];
};

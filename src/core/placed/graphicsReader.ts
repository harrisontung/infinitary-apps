import type { HostChildSpawner } from "../host";
import { SystemReader } from "./systemReader";

export {
  READ_SILENT_MS as GRAPHICS_SILENT_MS,
  READ_START_GAP_MS as GRAPHICS_START_GAP_MS,
  READ_WAIT_MS as GRAPHICS_WAIT_MS,
} from "./systemReader";

/** What the graphics chip answered; a part it did not answer is absent, never 0. */
export type GraphicsReading = {
  /** The share of the chip in use, 0 to 1. */
  busy?: number;
  /** The time the chip has spent on each program that uses it, in milliseconds by process number. */
  times?: ReadonlyMap<number, number>;
};

/** A reading as the process sends it (scripts/graphics-use.c). */
export type GraphicsAnswer = { busy?: number; times?: [number, number][] };

/**
 * The graphics chip's use, asked of a process of its own (`SystemReader`). A
 * chip that answers nothing at all, as on an Intel Mac, has its process ended.
 */
export class GraphicsReader extends SystemReader<GraphicsReading> {
  constructor(spawner: HostChildSpawner, now?: () => number) {
    super(spawner, {}, (answer) => graphicsReading(answer as GraphicsAnswer), now);
  }
}

function graphicsReading({ busy, times }: GraphicsAnswer): GraphicsReading | undefined {
  if (busy === undefined && times === undefined) return undefined;
  return {
    ...(busy === undefined ? {} : { busy }),
    ...(times === undefined ? {} : { times: new Map(times) }),
  };
}

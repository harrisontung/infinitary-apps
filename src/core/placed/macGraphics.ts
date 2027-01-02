import type { HostChildSpawner } from "../host";
import { loadBinProgram } from "../loadBin";
import { readerProgram } from "./readerProgram";

export { readerProgram as graphicsProgram } from "./readerProgram";

export const GRAPHICS_USE_PROGRAM = "infinitary-graphics-use";

/**
 * The small Mac program that reads the graphics chip (scripts/graphics-use.c),
 * which holds under a tenth of what a helper of the app's own does. Each
 * message asks it for one reading, a `GraphicsAnswer`.
 */
export function macGraphics(app: Parameters<typeof loadBinProgram>[0]): HostChildSpawner {
  return readerProgram(loadBinProgram(app, GRAPHICS_USE_PROGRAM));
}

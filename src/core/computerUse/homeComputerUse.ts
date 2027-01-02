import { join } from "node:path";
import { hostPlatform } from "../platform";
import { CuaDriver } from "./cuaDriver";
import { readMacApps } from "./macApps";
import { ComputerUse, type ComputerUseOptions } from "./owner";
import { NOTHING_ALLOWED } from "./permission";

/** How often the watch looks (docs/computer-use.md, "The watch"). */
const TEND_MS = 5_000;

/**
 * This computer's one owner of computer use, with its watch running; none
 * where no tool is supported yet. Ending it stops every tool it started.
 */
export function startComputerUse(
  options: Pick<ComputerUseOptions, "policyOff" | "open" | "sandboxed" | "pictures"> & {
    /** Infinitary's folder for computer use on this computer. */
    dir: string;
    /** Hears each change of this computer's policy. */
    onPolicy: (listener: () => void) => unknown;
    permission?: ComputerUseOptions["permission"];
  },
): { owner: ComputerUse; close: () => Promise<void> } | undefined {
  if (hostPlatform() !== "darwin") return undefined;
  const owner = new ComputerUse({
    ...options,
    adapter: new CuaDriver(join(options.dir, "cua-driver")),
    recordFile: join(options.dir, "record.json"),
    permission: options.permission ?? NOTHING_ALLOWED,
    apps: readMacApps,
    ownPids: [process.pid, process.ppid],
  });
  const tend = () =>
    void owner.tend().catch((error: unknown) => {
      // i18n-exempt: a line in the app's log
      console.warn(`[computer-use] the watch failed and looks again: ${String(error)}`);
    });
  tend();
  options.onPolicy(tend);
  const timer = setInterval(tend, TEND_MS);
  timer.unref?.();
  return {
    owner,
    close: () => {
      clearInterval(timer);
      return owner.shutdown();
    },
  };
}

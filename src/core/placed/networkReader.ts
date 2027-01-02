import type { loadBinProgram } from "../loadBin";
import { hostPlatform } from "../platform";
import { linuxNetwork } from "./linuxNetwork";
import { macNetwork } from "./macNetwork";
import type { NetworkReader } from "./networkPass";
import { windowsNetwork } from "./windowsNetwork";

/** This system's own way to read the network's use, none needing an administrator. */
export function networkReader(app: Parameters<typeof loadBinProgram>[0]): NetworkReader {
  const platform = hostPlatform();
  if (platform === "darwin") return macNetwork(app);
  return platform === "win32" ? windowsNetwork() : linuxNetwork();
}

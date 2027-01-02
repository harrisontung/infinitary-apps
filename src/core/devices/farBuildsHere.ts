import type { BuildFlavor } from "@shared/userDataFolders";
import { hostPlatform, thisDeviceSystem } from "../platform";
import type { StandIns } from "../standIns";
import { readLinuxInstallation } from "../update/linuxInstall";
import { FarBuilds } from "./farBuilds";
import { appBundleOf } from "./joinCommand";
import { PublishedBuilds, standInTapFetch } from "./publishedBuilds";

/**
 * The Infinitary this copy can put on another computer: itself, where it
 * can send itself whole, and the builds it sends a computer of another
 * system or chip (docs/devices.md, "Infinitary for another system"): this
 * app's own when it suits, else the one published for that system at this
 * version. Only an installed release reads the public tap; a development
 * run reads a stand-in tap a test names, or none, and so keeps link
 * pairing. `dir` keeps the published ones it fetched.
 */
export function farBuildsHere(options: {
  packaged: boolean;
  flavor: BuildFlavor;
  version: string;
  resourcesDir: string;
  standIns: Pick<StandIns, "publishedTap">;
  dir: string;
}): { appBundle: string | null; builds: FarBuilds } {
  const { packaged, standIns } = options;
  const appBundle = appBundleOf({
    packaged,
    executable: process.execPath,
    env: process.env,
    // An installed Linux app sends itself whole only as the AppImage it runs from.
    appImage:
      packaged && hostPlatform() === "linux"
        ? (readLinuxInstallation({
            chip: process.arch,
            resourcesDir: options.resourcesDir,
            execPath: process.execPath,
            env: process.env,
          }).appImage ?? null)
        : null,
  });
  const tapStandIn = standIns.publishedTap;
  const builds = new FarBuilds({
    own: () => appBundle,
    published:
      (packaged && options.flavor === "release") || tapStandIn
        ? new PublishedBuilds({
            version: options.version,
            dir: options.dir,
            ...(tapStandIn ? { fetchImpl: standInTapFetch(tapStandIn) } : {}),
          })
        : null,
    chip: thisDeviceSystem().chip ?? null,
  });
  return { appBundle, builds };
}

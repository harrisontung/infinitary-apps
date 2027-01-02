import { join } from "node:path";
import { readManagedPolicy } from "@core/policy/managedPolicy";
import { POLICY_ADDRESS_FOLDER, policyUserAgent } from "@core/policy/policyAddress";
import { readStandIns } from "@core/standIns";
import { app } from "electron";

/**
 * This computer's managed policy as a command that starts no app reads it
 * (`link`, and `start-at-boot` for a setup from another computer): the
 * administrator's own files, and the last copy kept of a policy read from an
 * address, which a command never fetches.
 */
export async function commandPolicy(dataDir: string) {
  const policy = await readManagedPolicy({
    standIns: readStandIns(app.isPackaged, process.env),
    address: {
      folder: join(dataDir, POLICY_ADDRESS_FOLDER),
      userAgent: policyUserAgent(app.getVersion()),
      loadOnly: true,
    },
  });
  return policy.effective;
}

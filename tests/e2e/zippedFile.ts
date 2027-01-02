import { gzipSync } from "node:zlib";
import type { ScriptedCall } from "../helpers/scriptedCalls";

/**
 * A crewmate's shell call that writes one file sent gzipped, for a file
 * longer than one shell call takes (`writeFilesCalls`, ./crewCards) whose
 * bytes are mostly the zeros `withSpaceBeforeMedia` puts in a recording.
 */
export function writeZippedFileCall({
  path,
  bytes,
}: {
  path: string;
  bytes: Buffer;
}): ScriptedCall {
  const sent = gzipSync(bytes).toString("base64");
  return {
    name: "bash",
    args: {
      command: `mkdir -p shots && printf '%s' '${sent}' | base64 --decode | gunzip > ${path}`,
    },
  };
}

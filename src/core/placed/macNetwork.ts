import type { HostChildSpawner } from "../host";
import { loadBinProgram } from "../loadBin";
import type { NetworkPass, NetworkReader } from "./networkPass";
import { readerProgram } from "./readerProgram";
import { SystemReader } from "./systemReader";

export const NETWORK_USE_PROGRAM = "infinitary-network-use";

/** An answer of the small Mac program that reads the network's use (scripts/network-use.c). */
type Answer = {
  since: number;
  ports?: { received: number; sent: number };
  programs?: [pid: number, received: number, sent: number][];
  answers?: [peer: string, near: 0 | 1, rttMs: number, leastMs: number, resent: number][];
};

export function macNetwork(app: Parameters<typeof loadBinProgram>[0]): NetworkReader {
  return macNetworkOver(readerProgram(loadBinProgram(app, NETWORK_USE_PROGRAM)));
}

/** A Mac whose system tells neither its ports nor its programs has the program ended. */
export function macNetworkOver(spawner: HostChildSpawner, now?: () => number): NetworkReader {
  return new SystemReader<NetworkPass | undefined>(
    spawner,
    undefined,
    (answer) => passOf(answer as Answer),
    now,
  );
}

function passOf({ since, ports, programs, answers }: Answer): NetworkPass | undefined {
  if (!ports && !programs) return undefined;
  return {
    at: performance.now(),
    counter: String(since),
    ...(ports ? { ports: new Map([["ports", ports]]) } : {}),
    ...(programs
      ? { programs: new Map(programs.map(([pid, received, sent]) => [pid, { received, sent }])) }
      : {}),
    ...(answers
      ? {
          answers: answers.map(([peer, near, rttMs, leastMs, resent]) => ({
            peer,
            near: near === 1,
            rttMs,
            leastMs,
            resent: resent > 0,
          })),
        }
      : {}),
  };
}

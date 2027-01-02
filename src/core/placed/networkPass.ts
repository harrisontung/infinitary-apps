import { BlockList, isIP } from "node:net";

/** Bytes that came in and went out. */
export type NetworkBytes = { received: number; sent: number };

/** One connection that just got an answer: how long it takes now, and at its best. */
export type NetworkAnswer = {
  /** The far address, kept in memory alone to compare times to the same place. */
  peer: string;
  /** On a private network, which the answer may never have left. */
  near: boolean;
  rttMs: number;
  leastMs: number;
  /** Something had to be sent again since the last pass: an answer got lost. */
  resent: boolean;
};

/**
 * What one system says of its network use at one moment. A part it cannot read
 * is absent, never 0. Counts only grow, and two passes compare only while they
 * name the same counter.
 */
export type NetworkPass = {
  /** Monotonic, on this thread's `performance.now()`. */
  at: number;
  counter: string;
  /** Each network port's counts, by its name; loopback and virtual links are none. */
  ports?: ReadonlyMap<string, NetworkBytes>;
  /** Each program's counts over connections that leave this computer, by process number. */
  programs?: ReadonlyMap<number, NetworkBytes>;
  answers?: readonly NetworkAnswer[];
};

/** One system's way to read it (docs/helper/network-use.md). `read` never rejects. */
export type NetworkReader = { read(): Promise<NetworkPass | undefined>; dispose(): void };

/**
 * Links that never leave a computer by themselves: loopback, and containers'
 * and virtual machines' own.
 */
export const INSIDE_LINK =
  /^(?:lo|docker|br-|veth|virbr|lxc|lxd|incus|cni|podman|vnet|vmnet|vmenet|flannel|cali|ifb|bridge\d{3}|vEthernet \((?:WSL|Default))/;

const NEAR = new BlockList();
for (const [net, bits] of [
  ["10.0.0.0", 8],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["169.254.0.0", 16],
  ["100.64.0.0", 10],
] as const)
  NEAR.addSubnet(net, bits, "ipv4");
NEAR.addSubnet("fe80::", 10, "ipv6");
NEAR.addSubnet("fc00::", 7, "ipv6");

export function isNear(address: string): boolean {
  return NEAR.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
}

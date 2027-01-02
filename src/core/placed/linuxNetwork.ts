import { access, readFile } from "node:fs/promises";
import { isIP } from "node:net";
import { hostEnv } from "../hostEnv";
import { programOutput } from "../programThread";
import {
  INSIDE_LINK,
  isNear,
  type NetworkAnswer,
  type NetworkBytes,
  type NetworkReader,
} from "./networkPass";

/** `ss` answers in milliseconds; one stuck on a busy computer costs its reading the programs. */
const SS_LIMIT_MS = 2_000;

/** Every link's counts in `/proc/net/dev`, by its name. */
export function linksFromProc(text: string): Map<string, NetworkBytes> {
  const links = new Map<string, NetworkBytes>();
  for (const line of text.split("\n")) {
    const [, name, counts] = /^\s*(\S+):\s*(\d.*)$/.exec(line) ?? [];
    if (!name || !counts) continue;
    const fields = counts.trim().split(/\s+/).map(Number);
    const [received, sent] = [fields[0], fields[8]];
    if (Number.isSafeInteger(received) && Number.isSafeInteger(sent))
      links.set(name, { received: received as number, sent: sent as number });
  }
  return links;
}

/** The links a default route leaves by, in `/proc/net/route`. */
export function defaultLinks(text: string): Set<string> {
  const links = new Set<string>();
  for (const line of text.split("\n").slice(1)) {
    const [name, destination, , , , , , mask] = line.trim().split(/\s+/);
    if (name && destination === "00000000" && mask === "00000000") links.add(name);
  }
  return links;
}

/**
 * The network ports among a computer's links: those with hardware behind them.
 * One that hands its traffic to another such port, as a virtual computer's
 * second card does, counts there alone. A container has none, so the link its
 * default route leaves by stands in.
 */
async function portsOf(
  links: ReadonlyMap<string, NetworkBytes>,
): Promise<Map<string, NetworkBytes>> {
  const has = (path: string) =>
    access(path).then(
      () => true,
      () => false,
    );
  const ports = new Map<string, NetworkBytes>();
  await Promise.all(
    [...links].map(async ([name, bytes]) => {
      const at = `/sys/class/net/${name}`;
      if (INSIDE_LINK.test(name) || !(await has(`${at}/device`))) return;
      if (!(await has(`${at}/master/device`))) ports.set(name, bytes);
    }),
  );
  if (ports.size) return ports;
  const route = await readFile("/proc/net/route", "utf8").catch(() => "");
  const leaving = defaultLinks(route);
  return new Map([...links].filter(([name]) => leaving.has(name) && name !== "lo"));
}

export type Socket = {
  key: string;
  pid: number;
  peer: string;
  rttMs?: number;
  leastMs?: number;
  resent: number;
} & NetworkBytes;

/** An address `ss` prints with its port, such as `10.0.0.4%eth0:22`, `[::1]:80` or a mapped IPv4 one. */
function hostOf(printed: string): string | undefined {
  const [, bracketed, plain] = /^(?:\[([^\]]+)\]|([^[\]]+)):\d+$/.exec(printed) ?? [];
  const host = (bracketed ?? plain)?.replace(/%.*$/, "").replace(/^::ffff:(?=\d+\.)/, "");
  return host && isIP(host) ? host : undefined;
}

/**
 * The open TCP connections of `ss -tinpH`, each with the program that holds it:
 * the kernel names only programs of the account that asks. One held by several
 * counts for the first, since a program hands its connections to its own children.
 */
export function socketsFromSs(text: string): Socket[] {
  const sockets: Socket[] = [];
  // Each connection's own line is followed by one that starts with a space and holds its figures.
  for (const line of text.replace(/\n[ \t]+/g, " ").split("\n")) {
    const [, local, far] = /^\S+\s+\d+\s+\d+\s+(\S+)\s+(\S+)/.exec(line) ?? [];
    const pid = Number(/users:\(\(".*?",pid=(\d+)/.exec(line)?.[1]);
    const here = local && hostOf(local);
    const peer = far && hostOf(far);
    if (!here || !peer || !pid || /^(?:127\.|::1$)/.test(peer) || here === peer) continue;
    const figure = (name: string) => {
      const [, value] = new RegExp(`\\s${name}:([\\d.]+)`).exec(line) ?? [];
      return value === undefined ? undefined : Number(value);
    };
    const rttMs = figure("rtt");
    const leastMs = figure("minrtt");
    sockets.push({
      key: `${local} ${far}`,
      pid,
      peer,
      // The kernel leaves out a count that is still 0.
      received: figure("bytes_received") ?? 0,
      sent: figure("bytes_sent") ?? figure("bytes_acked") ?? 0,
      resent: figure("bytes_retrans") ?? 0,
      ...(rttMs === undefined ? {} : { rttMs }),
      ...(leastMs === undefined ? {} : { leastMs }),
    });
  }
  return sockets;
}

/**
 * Adds up each program's bytes from one listing of its open connections to the
 * next. What a connection carried before it was first listed counts only when
 * it opened after the first listing.
 */
export class SocketCounts {
  private open: ReadonlyMap<string, Socket> | undefined;
  private programs = new Map<number, NetworkBytes>();

  next(sockets: readonly Socket[]): {
    programs: Map<number, NetworkBytes>;
    answers: NetworkAnswer[];
  } {
    const first = !this.open;
    const answers: NetworkAnswer[] = [];
    const counts = new Map<number, NetworkBytes>();
    for (const socket of sockets) {
      const before = this.open?.get(socket.key);
      // The same two addresses carried a new connection since, whose counts began again.
      const last =
        before && before.received <= socket.received && before.sent <= socket.sent
          ? before
          : undefined;
      const sum = counts.get(socket.pid) ??
        this.programs.get(socket.pid) ?? { received: 0, sent: 0 };
      const from = last ?? (first ? socket : { received: 0, sent: 0, resent: 0 });
      counts.set(socket.pid, {
        received: sum.received + socket.received - from.received,
        sent: sum.sent + socket.sent - from.sent,
      });
      if (!first && socket.sent > from.sent && socket.rttMs && socket.leastMs)
        answers.push({
          peer: socket.peer,
          near: isNear(socket.peer),
          rttMs: socket.rttMs,
          leastMs: socket.leastMs,
          resent: socket.resent > from.resent,
        });
    }
    this.open = new Map(sockets.map((socket) => [socket.key, socket]));
    this.programs = counts;
    return { programs: counts, answers };
  }
}

/**
 * Linux's own counts: each link's in `/proc`, and the kernel's socket list for
 * the programs of the app's own account, which `ss` prints. A computer without
 * `ss` has no count by program.
 */
export function linuxNetwork(): NetworkReader {
  const counts = new SocketCounts();
  let ended = false;
  const listed = async () => {
    const printed = await programOutput(
      {
        file: "ss",
        args: ["-tinpH"],
        env: hostEnv({ LC_ALL: "C" }),
        maxBuffer: 16 * 1024 * 1024,
      },
      SS_LIMIT_MS,
    );
    return counts.next(socketsFromSs(printed));
  };
  return {
    read: async () => {
      if (ended) return undefined;
      const [links, programs] = await Promise.all([
        readFile("/proc/net/dev", "utf8").then(linksFromProc, () => undefined),
        listed().catch(() => undefined),
      ]);
      const at = performance.now();
      const ports = links && (await portsOf(links));
      if (!ports?.size && !programs) return undefined;
      return { at, counter: "linux", ...(ports?.size ? { ports } : {}), ...programs };
    },
    dispose: () => {
      ended = true;
    },
  };
}

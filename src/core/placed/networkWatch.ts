import { createHash } from "node:crypto";
import { networkInterfaces } from "node:os";
import { RESOURCE_MAX_AGE_MS, type ResourceNetwork } from "@shared/resources";
import {
  fillsLink,
  fullSpeed,
  LATE_MS,
  type LinkFilled,
  type LinkReading,
  type LinkStretch,
  nextLinkStretch,
} from "./linkStretch";
import {
  INSIDE_LINK,
  type NetworkAnswer,
  type NetworkBytes,
  type NetworkPass,
  type NetworkReader,
} from "./networkPass";
import type { ProcessReading } from "./processResources";
import { type RelayWord, readRelays } from "./relayWords";

/** The far places whose quiet time is kept, the last heard from ones. */
const PLACES_KEPT = 1_000;
/** How long a relay that is not heard stays known, such as one whose file could not be read once. */
const RELAY_KEPT_MS = 60_000;
/**
 * A computer that receives this much more than its link's known speed has shown
 * that speed is not the link's any more, such as on another network.
 */
const PAST_KNOWN = 1.25;

/**
 * How much later than their quiet time the answers a computer's programs wait
 * for come. A place's quiet time is the least any answer from it took; one first
 * heard while answers come late has none yet, since its best is late as well.
 */
export class AnswerTimes {
  private readonly places = new Map<string, { leastMs: number; quiet: boolean }>();
  private known: { lateMs: number; at: number } | undefined;

  /** The middle place's lateness, by places that answered now; else what was known up to ten seconds ago. */
  late(answers: readonly NetworkAnswer[], at: number): number | undefined {
    const now = new Map<string, { near: boolean; lateMs: number }>();
    for (const { peer, near, rttMs, leastMs, resent } of answers) {
      const place = this.places.get(peer) ?? { leastMs, quiet: false };
      place.leastMs = Math.min(place.leastMs, leastMs, rttMs);
      // Set again so the map's order is when each was last heard from.
      this.places.delete(peer);
      this.places.set(peer, place);
      const over = rttMs - place.leastMs;
      const lateMs = resent ? Math.max(over, LATE_MS) : over;
      now.set(peer, { near, lateMs: Math.min(lateMs, now.get(peer)?.lateMs ?? lateMs) });
    }
    for (const peer of this.places.keys()) {
      if (this.places.size <= PLACES_KEPT) break;
      this.places.delete(peer);
    }
    // An answer from the same private network may never have crossed the link.
    const far = [...now].filter(([, { near }]) => !near);
    const heard = far.length ? far : [...now];
    const judged = heard
      .filter(([peer]) => this.places.get(peer)?.quiet)
      .map(([, { lateMs }]) => lateMs)
      .toSorted((a, b) => a - b);
    const middle = judged[Math.floor((judged.length - 1) / 2)];
    if (middle !== undefined) this.known = { lateMs: middle, at };
    else if (this.known && at - this.known.at > RESOURCE_MAX_AGE_MS) this.known = undefined;
    if (!this.known || this.known.lateMs < LATE_MS)
      for (const peer of now.keys()) {
        const place = this.places.get(peer);
        if (place) place.quiet = true;
      }
    return this.known?.lateMs;
  }

  forget(): void {
    this.places.clear();
    this.known = undefined;
  }
}

/** What passed between two readings; a part neither told is absent, never 0. */
type Passed = {
  at: number;
  ms: number;
  ports?: NetworkBytes;
  /** What each program received, by process number. */
  programs?: ReadonlyMap<number, number>;
  lateMs?: number;
  /** The process numbers of the relays that carry a download that gives way. */
  relays: ReadonlySet<number>;
};

export type NetworkWatchOptions = {
  reader: NetworkReader;
  /** The folder this computer's paced downloads tell what they carry in (`DownloadPresence`). */
  relayFolder: string;
  /** Whether nobody is there, by the word a paced download follows (`nobodyHere`). */
  away: () => boolean;
  /** Which network this computer is on, by its own addresses: another one has other times and speeds. */
  addresses?: () => string;
};

/**
 * This computer's network use from one resource reading to the next, and the
 * task that fills its link (docs/helper/network-use.md). It only reads.
 */
export class NetworkWatch {
  private readonly times = new AnswerTimes();
  private last: NetworkPass | undefined;
  /** What each relay had carried when it was last heard. */
  private readonly heard = new Map<number, { received: number; at: number }>();
  private network: string | undefined;
  private stretch: LinkStretch | undefined;
  /** The same minute whether or not someone is there, which shows the link's speed. */
  private link: LinkStretch | undefined;
  private speed: number | undefined;
  private filled: LinkFilled | undefined;
  /** Whose each program was at the last reading, for one that ended since. */
  private held: ReadonlyMap<number, Held> = new Map();

  constructor(private readonly options: NetworkWatchOptions) {}

  /** Takes the counts a first reading starts from, unless the last reading's are still fresh. */
  async begin(): Promise<void> {
    if (!this.last || performance.now() - this.last.at > RESOURCE_MAX_AGE_MS) await this.passed();
  }

  async passed(): Promise<Passed | undefined> {
    const [pass, relays] = await Promise.all([
      this.options.reader.read(),
      readRelays(this.options.relayFolder),
    ]);
    if (!pass) return undefined;
    const last = this.last;
    this.last = pass;
    const carried = new Map([...this.heard].map(([pid, { received }]) => [pid, received]));
    for (const { pid, received } of relays) this.heard.set(pid, { received, at: pass.at });
    for (const [pid, { at }] of this.heard)
      if (pass.at - at > RELAY_KEPT_MS) this.heard.delete(pid);
    const network = (this.options.addresses ?? ownAddresses)();
    if (network !== this.network) {
      this.network = network;
      this.times.forget();
      this.link = this.stretch = this.speed = this.filled = undefined;
    }
    // Answers count from the last line of the reader's, so they stand without the one before.
    const lateMs = (pass.answers && this.times.late(pass.answers, pass.at)) ?? latestOf(relays);
    const ms = last ? pass.at - last.at : 0;
    if (!last || last.counter !== pass.counter || ms <= 0 || ms > RESOURCE_MAX_AGE_MS)
      return undefined;
    const ports = portsSince(last.ports, pass.ports);
    const programs = programsSince(last, pass, carried, relays);
    return {
      at: pass.at,
      ms,
      ...(ports ? { ports } : {}),
      ...(programs ? { programs } : {}),
      ...(lateMs === undefined ? {} : { lateMs }),
      relays: new Set(
        [...this.heard].flatMap(([pid, { at }]) =>
          pass.at - at <= RESOURCE_MAX_AGE_MS ? [pid] : [],
        ),
      ),
    };
  }

  /** The reading's network figure, given the programs listed beside it and whose each is. */
  observe(
    passed: Passed | undefined,
    rows: readonly ProcessReading[] | null,
    owners: ReadonlyMap<number, string> | undefined,
  ): ResourceNetwork | undefined {
    const held = rows && owners ? holders(rows, owners) : undefined;
    const before = this.held;
    if (held) this.held = held;
    const now = passed?.at ?? performance.now();
    const reading: LinkReading = {
      received: passed?.ports?.received,
      sent: passed?.ports?.sent,
      lateMs: passed?.lateMs,
      nobodyThere: this.options.away(),
      downloads: undefined,
    };
    const downloads = new Map<string, { taskId: string; received: number }>();
    const paced = new Set<string>();
    /** What each task or other program took: one that takes most of a full link shows its speed. */
    const takers = new Map<string, { taskId: string; received: number }>();
    for (const pid of passed?.relays ?? []) {
      const download = held?.get(pid)?.download;
      if (download) paced.add(download);
    }
    for (const [pid, received] of passed?.programs ?? []) {
      const of = held?.get(pid) ?? before.get(pid);
      if (received <= 0) continue;
      const taker = of?.taskId ?? String(pid);
      takers.set(taker, {
        taskId: taker,
        received: (takers.get(taker)?.received ?? 0) + received,
      });
      if (!of) continue;
      const sum = downloads.get(of.download)?.received ?? 0;
      downloads.set(of.download, { taskId: of.taskId, received: sum + received });
    }
    if (passed?.programs && held) reading.downloads = downloads;
    this.stretch = nextLinkStretch(this.stretch, reading, now);
    this.link = nextLinkStretch(
      this.link,
      { ...reading, nobodyThere: false, downloads: passed?.programs && takers },
      now,
    );
    this.filled = fillsLink(this.stretch, this.filled);
    if (!passed?.ports) return undefined;
    const seconds = passed.ms / 1000;
    const received = passed.ports.received / seconds;
    // Late answers alone may be another device's doing, whose share of the link nothing here tells.
    if (fillsLink(this.link)) this.speed = Math.max(fullSpeed(this.link) ?? 0, this.speed ?? 0);
    if (this.speed && received > this.speed * PAST_KNOWN) this.speed = undefined;
    const filled = this.filled;
    return {
      receivedBytesPerSecond: Math.round(received),
      sentBytesPerSecond: Math.round(passed.ports.sent / seconds),
      ...(this.speed
        ? {
            link: {
              bytesPerSecond: Math.round(this.speed),
              receivedShare: Math.min(1, received / this.speed),
            },
          }
        : {}),
      ...(filled
        ? {
            filledBy: {
              taskId: filled.taskId,
              receivedBytesPerSecond: Math.round(filled.bytesPerSecond),
              part: filled.part,
              lateMs: Math.round(filled.lateMs),
              overMs: filled.overMs,
              download: filled.download,
              ...(paced.has(filled.download) ? { paced: true as const } : {}),
            },
          }
        : {}),
    };
  }

  dispose(): void {
    this.options.reader.dispose();
  }
}

/** The latest answer any relay waited for: each times its own download's server. */
function latestOf(relays: readonly RelayWord[]): number | undefined {
  const late = relays.flatMap(({ lateMs }) => (lateMs === undefined ? [] : [lateMs]));
  return late.length ? Math.max(...late) : undefined;
}

type Held = { taskId: string; download: string };

/**
 * Whose each program is, and the download it is part of: the command it runs
 * in, which leads a process group, on Windows a job, of its own. Programs in a
 * group another owner leads, such as a model session's in the app's own, each
 * stand for themselves.
 */
function holders(
  rows: readonly ProcessReading[],
  owners: ReadonlyMap<number, string>,
): Map<number, Held> {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const held = new Map<number, Held>();
  for (const row of rows) {
    const taskId = owners.get(row.pid);
    if (!taskId) continue;
    const leader = byPid.get(row.group);
    const command =
      row.group > 0 && (row.groupStarted || !leader || owners.get(row.group) === taskId)
        ? `${row.group}:${row.groupStarted ?? leader?.started ?? "ended"}`
        : `${row.pid}:${row.started}`;
    // Process numbers and births stay on their computer, so what crosses is a name made of them.
    const name = createHash("sha256").update(`${taskId}:${command}`).digest("hex").slice(0, 16);
    held.set(row.pid, { taskId, download: name });
  }
  return held;
}

function portsSince(
  last: NetworkPass["ports"],
  now: NetworkPass["ports"],
): NetworkBytes | undefined {
  if (!last || !now) return undefined;
  const sum = { received: 0, sent: 0 };
  let any = false;
  for (const [name, bytes] of now) {
    const before = last.get(name);
    if (!before) continue;
    // A port that began again from 0 tells nothing of what passed.
    if (bytes.received < before.received || bytes.sent < before.sent) return undefined;
    any = true;
    sum.received += bytes.received - before.received;
    sum.sent += bytes.sent - before.sent;
  }
  return any ? sum : undefined;
}

/**
 * What each program received. Where the system tells no program's traffic, as
 * on Windows, the relays tell their own, and with none there is nothing known.
 */
function programsSince(
  last: NetworkPass,
  now: NetworkPass,
  carried: ReadonlyMap<number, number>,
  relays: readonly RelayWord[],
): Map<number, number> | undefined {
  const counts = ({ programs }: NetworkPass) =>
    programs ? new Map([...programs].map(([pid, { received }]) => [pid, received])) : undefined;
  const before = counts(last);
  const after = counts(now);
  if (before && after) return since(before, after);
  if (after || before || !relays.length) return undefined;
  return since(carried, new Map(relays.map(({ pid, received }) => [pid, received])));
}

function since(last: ReadonlyMap<number, number>, now: ReadonlyMap<number, number>) {
  return new Map([...now].map(([pid, bytes]) => [pid, Math.max(0, bytes - (last.get(pid) ?? 0))]));
}

/** This computer's own addresses on its networks. A tunnel's count, for it changes the way out; a virtual machine's do not. */
function ownAddresses(): string {
  return Object.entries(networkInterfaces())
    .filter(([name]) => !INSIDE_LINK.test(name))
    .flatMap(([name, addresses]) =>
      (addresses ?? [])
        .filter(({ family, internal }) => family === "IPv4" && !internal)
        .map(({ address }) => `${name} ${address}`),
    )
    .toSorted()
    .join();
}

import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { NetworkAnswer, NetworkPass } from "./networkPass";
import { AnswerTimes, NetworkWatch } from "./networkWatch";
import type { ProcessReading } from "./processResources";
import { readRelays } from "./relayWords";
import { ResourceSampler } from "./resourceSampler";
import { portsFromIfTable } from "./windowsNetwork";

// The approved plan of INF-24956, part 2, and the captain's "the panel should display network
// usage as "net" as well" (docs/helper/network-use.md).

const MB = 1_000_000;
const CURL = 97157;
const SHELL = 97150;
const row = (pid: number, group: number): ProcessReading => ({
  pid,
  parent: 4301,
  group,
  started: `Tue Nov  3 21:25:${10 + (pid % 10)} 2026`,
  residentBytes: MB,
});
const rows = [row(SHELL, SHELL), row(CURL, SHELL), row(662, 662)];
const owners = new Map([
  [SHELL, "voice"],
  [CURL, "voice"],
]);

const answer = (peer: string, rttMs: number, more: Partial<NetworkAnswer> = {}): NetworkAnswer => ({
  peer,
  near: false,
  rttMs,
  leastMs: 20,
  resent: false,
  ...more,
});

/** A computer whose counts go on two seconds at a time. */
function computer(options: { relayFolder?: string; away?: () => boolean } = {}) {
  const queue: (NetworkPass | undefined)[] = [];
  let addresses = "en0 192.168.1.20";
  const watch = new NetworkWatch({
    reader: { read: async () => queue.shift(), dispose: () => {} },
    relayFolder: options.relayFolder ?? join(scratchDir("network-"), "downloads"),
    away: options.away ?? (() => false),
    addresses: () => addresses,
  });
  let at = 0;
  let received = 281_404 * MB;
  let sent = 62_551 * MB;
  let took = 0;
  return {
    move: (to: string) => {
      addresses = to;
    },
    /** One reading after `seconds`: megabytes a second in, out, and by curl, and how long answers take. */
    read: async (
      [into, out, curl, rtt]: [number, number, number, number],
      { seconds = 2, without = [] as (keyof NetworkPass)[] } = {},
    ) => {
      at += seconds * 1000;
      received += into * MB * seconds;
      sent += out * MB * seconds;
      took += curl * MB * seconds;
      const pass: NetworkPass = {
        at,
        counter: "1",
        ports: new Map([["ports", { received, sent }]]),
        programs: new Map([[CURL, { received: took, sent: 0 }]]),
        answers: [answer("160.79.104.10", rtt)],
      };
      for (const part of without) delete pass[part];
      queue.push(pass);
      return watch.observe(await watch.passed(), rows, owners);
    },
    missed: async () => {
      at += 2_000;
      queue.push(undefined);
      return watch.observe(await watch.passed(), rows, owners);
    },
  };
}

describe("a computer's network use", () => {
  it("is on every reading from the second, with a share only once a full link showed its speed", async () => {
    const mac = computer();
    expect(await mac.read([3, 1, 0, 20])).toBeUndefined();
    expect(await mac.read([3, 1, 0, 20])).toEqual({
      receivedBytesPerSecond: 3 * MB,
      sentBytesPerSecond: MB,
    });
    let last = await mac.read([11.6, 0.1, 10, 450]);
    for (let over = 0; over < 29; over++) last = await mac.read([11.6, 0.1, 10, 450]);
    // 58 seconds of it: not a whole minute yet.
    expect(last).toEqual({ receivedBytesPerSecond: 11.6 * MB, sentBytesPerSecond: 0.1 * MB });
    last = await mac.read([11.6, 0.1, 10, 450]);
    expect(last?.link).toEqual({ bytesPerSecond: 11.6 * MB, receivedShare: 1 });
    expect(last?.filledBy).toEqual({
      taskId: "voice",
      receivedBytesPerSecond: 10 * MB,
      part: expect.closeTo(10 / 11.6),
      lateMs: 430,
      overMs: 60_000,
      download: expect.stringMatching(/^[0-9a-f]{16}$/),
    });
    // The link's speed stays known once the download is gone, and its name goes.
    last = await mac.read([2.9, 0.1, 0, 20]);
    expect(last?.link).toEqual({ bytesPerSecond: 11.6 * MB, receivedShare: 0.25 });
    expect(last?.filledBy).toBeUndefined();
    // More than the link held, or another network, shows the speed is not its own any more.
    expect((await mac.read([30, 0.1, 0, 20]))?.link).toBeUndefined();
  });

  it("forgets the link's speed on another network", async () => {
    const mac = computer();
    await mac.read([3, 1, 0, 20]);
    for (let over = 0; over <= 31; over++) await mac.read([11.6, 0.1, 10, 450]);
    expect((await mac.read([3, 1, 0, 20]))?.link).toBeDefined();
    mac.move("en0 10.0.0.7");
    expect(await mac.read([3, 1, 0, 20])).toEqual({
      receivedBytesPerSecond: 3 * MB,
      sentBytesPerSecond: MB,
    });
  });

  it("leaves out what the system did not tell, never 0, over every set of missing parts", async () => {
    const parts = ["ports", "programs", "answers"] as const;
    for (let set = 0; set < 8; set++) {
      const without = parts.filter((_, index) => set & (1 << index));
      const mac = computer();
      await mac.read([3, 1, 0, 20]);
      await mac.read([3, 1, 0, 20]);
      let last = await mac.read([11.6, 0.1, 10, 450], { without });
      for (let over = 0; over <= 31; over++)
        last = await mac.read([11.6, 0.1, 10, 450], { without });
      if (without.includes("ports")) expect(last).toBeUndefined();
      else {
        expect(last?.receivedBytesPerSecond).toBe(11.6 * MB);
        expect(last?.link === undefined).toBe(without.length > 0);
        expect(last?.filledBy === undefined).toBe(without.length > 0);
      }
    }
    const mac = computer();
    await mac.read([3, 1, 0, 20]);
    expect(await mac.missed()).toBeUndefined();
    // The counts went on meanwhile, so the next reading covers both.
    expect((await mac.read([3, 1, 0, 20]))?.receivedBytesPerSecond).toBe(1.5 * MB);
  });

  it("stops naming a download once ten seconds pass with no fact, and a later one starts its own minute", async () => {
    const mac = computer();
    await mac.read([3, 1, 0, 20]);
    let last = await mac.read([11.6, 0.1, 10, 450]);
    for (let over = 0; over <= 30; over++) last = await mac.read([11.6, 0.1, 10, 450]);
    expect(last?.filledBy).toBeDefined();
    const programs = { without: ["programs"] as (keyof NetworkPass)[] };
    for (let silent = 0; silent < 5; silent++)
      expect((await mac.read([0.1, 0.1, 0, 20], programs))?.filledBy).toBeDefined();
    expect((await mac.read([0.1, 0.1, 0, 20], programs))?.filledBy).toBeUndefined();
    expect((await mac.read([11.6, 0.1, 10, 450]))?.filledBy).toBeUndefined();
    expect((await mac.read([11.6, 0.1, 10, 450]))?.filledBy).toBeUndefined();
  });

  it("counts only a relay's word where the system tells no program's traffic, as on Windows", async () => {
    const relayFolder = scratchDir("relays-");
    const say = (received: number, late: string, age = 0) =>
      writeFileSync(
        join(relayFolder, `relay-${CURL}`),
        `${Date.now() - age} ${received * MB} ${late}\n`,
      );
    const windows = computer({ relayFolder });
    const without = ["programs", "answers"] as const;
    const go = async (word: (reading: number) => void) => {
      let last: Awaited<ReturnType<typeof windows.read>>;
      for (let reading = 0; reading <= 32; reading++) {
        word(reading);
        last = await windows.read([11.6, 0.1, 10, 450], { without: [...without] });
      }
      return last;
    };
    const named = await go((reading) => say(reading * 20, "430"));
    expect(named?.filledBy).toMatchObject({
      taskId: "voice",
      receivedBytesPerSecond: 10 * MB,
      lateMs: 430,
      paced: true,
    });
    // An old word, and no relay at all, tell nothing of what programs receive.
    for (const age of [7_000, 120_000]) {
      const old = await go((reading) => say(reading * 20, "430", age));
      expect(old?.filledBy).toBeUndefined();
      expect(old?.receivedBytesPerSecond).toBe(11.6 * MB);
    }
  });

  it("keeps a relay whose word one reading missed, and counts only what it carried since", async () => {
    const relayFolder = scratchDir("relays-");
    const say = (pid: number, received: number) =>
      writeFileSync(join(relayFolder, `relay-${pid}`), `${Date.now()} ${received * MB} 430\n`);
    const windows = computer({ relayFolder });
    let last: Awaited<ReturnType<typeof windows.read>>;
    for (let reading = 0; reading <= 32; reading++) {
      say(SHELL, 0);
      if (reading === 20) rmSync(join(relayFolder, `relay-${CURL}`));
      else say(CURL, reading * 20);
      last = await windows.read([11.6, 0.1, 10, 450], { without: ["programs", "answers"] });
    }
    expect(last?.filledBy?.receivedBytesPerSecond).toBe(10 * MB);

    rmSync(join(relayFolder, `relay-${SHELL}`));
    const mac = computer({ relayFolder });
    await mac.read([3, 1, 0, 20]);
    for (let over = 0; over <= 31; over++) last = await mac.read([11.6, 0.1, 10, 450]);
    expect(last?.filledBy?.paced).toBe(true);
    rmSync(join(relayFolder, `relay-${CURL}`));
    expect((await mac.read([11.6, 0.1, 10, 450]))?.filledBy?.paced).toBe(true);
  });

  it("hears a word a relay writes while the folder is being read", async () => {
    const relayFolder = scratchDir("relays-");
    const say = (received: number) =>
      writeFileSync(join(relayFolder, `relay-${CURL}`), `${Date.now()} ${received} -\n`);
    say(1);
    const reading = readRelays(relayFolder);
    const from = Date.now();
    while (Date.now() - from < 5);
    say(2);
    expect(await reading).toEqual([{ pid: CURL, received: 2 }]);
  });

  it("learns the link's speed only from a program here that takes most of it, and keeps a higher one", async () => {
    // Another device fills the link, and this computer gets a trickle with late answers.
    const trickle = async (mac: ReturnType<typeof computer>, speed: number, curl: number) => {
      let last = await mac.read([speed, 0.01, curl, 450]);
      for (let over = 0; over <= 31; over++) last = await mac.read([speed, 0.01, curl, 450]);
      return last?.link;
    };
    for (const [speed, curl] of [
      [0.1, 0.1],
      [3, 1],
    ] as const) {
      const mac = computer();
      await mac.read([3, 1, 0, 20]);
      expect(await trickle(mac, speed, curl)).toBeUndefined();
    }
    const mac = computer();
    await mac.read([3, 1, 0, 20]);
    expect((await trickle(mac, 11.6, 10))?.bytesPerSecond).toBe(11.6 * MB);
    expect(await trickle(mac, 2.9, 2.9)).toEqual({
      bytesPerSecond: 11.6 * MB,
      receivedShare: 0.25,
    });
  });

  it("takes no burst at the end of a minute of late answers for a full link", async () => {
    const mac = computer();
    await mac.read([0.02, 0.001, 0, 20]);
    for (let over = 0; over < 60; over += 2) await mac.read([0.02, 0.001, 0, 300]);
    for (const into of [1.55, 6.52, 3.19, 6.52]) {
      const last = await mac.read([into, 0.01, into * 0.97, 300]);
      expect(last).toEqual({
        receivedBytesPerSecond: expect.any(Number),
        sentBytesPerSecond: expect.any(Number),
      });
    }
  });

  it("names nobody on a computer that says nobody is there", async () => {
    const mac = computer({ away: () => true });
    await mac.read([3, 1, 0, 20]);
    let last = await mac.read([11.6, 0.1, 10, 450]);
    for (let over = 0; over <= 31; over++) last = await mac.read([11.6, 0.1, 10, 450]);
    expect(last?.filledBy).toBeUndefined();
    expect(last?.link).toBeDefined();
  });
});

describe("a fault in the network's figures", () => {
  const fault = () => {
    throw new Error("uv_interface_addresses returned Unknown system error 1");
  };
  const whole = {
    begin: async () => {},
    passed: async () => undefined,
    observe: () => ({ receivedBytesPerSecond: 3 * MB, sentBytesPerSecond: MB }),
    dispose: () => {},
  };
  const sampled = (network: typeof whole) => {
    let clock = 0;
    let tick = 0;
    return new ResourceSampler({
      memory: () => ({ totalBytes: 48 * 1024 ** 3, freeBytes: 30 * 1024 ** 3 }),
      cpus: () => {
        tick += 1;
        const times = { user: 28 * tick, nice: 0, sys: 0, idle: 72 * tick, irq: 0 };
        return [{ model: "Apple M4 Pro", speed: 24, times }];
      },
      now: () => clock,
      wait: async (ms) => {
        clock += ms;
      },
      network,
    }).read();
  };

  it("leaves only that figure out of the computer's reading", async () => {
    const rest = {
      status: "sampled",
      cpu: { idleFraction: 0.72 },
      memory: { totalBytes: 48 * 1024 ** 3 },
    };
    expect(await sampled(whole)).toMatchObject({ ...rest, network: { sentBytesPerSecond: MB } });
    for (const part of [
      { begin: async () => fault() },
      { passed: async () => fault() },
      { observe: fault },
    ])
      expect(await sampled({ ...whole, ...part })).toMatchObject(rest);
    expect(await sampled({ ...whole, observe: fault })).not.toHaveProperty("network");
  });
});

describe("how late answers come", () => {
  it("is the middle place's, the same private network counted only when nothing farther answers", () => {
    const times = new AnswerTimes();
    const quiet = ["a", "b", "c", "d"].map((peer) => answer(peer, 20));
    times.late(quiet, 0);
    expect(times.late([answer("a", 320), answer("b", 220), answer("c", 20)], 2_000)).toBe(200);
    expect(times.late([answer("a", 320), answer("d", 20, { near: true })], 4_000)).toBe(300);
    expect(times.late([answer("d", 25, { near: true })], 6_000)).toBe(5);
  });

  it("counts an answer that got lost as late", () => {
    const times = new AnswerTimes();
    times.late([answer("a", 20)], 0);
    expect(times.late([answer("a", 21, { resent: true })], 2_000)).toBe(100);
  });

  it("does not take a place first heard while answers come late for one in time", () => {
    const times = new AnswerTimes();
    times.late([answer("a", 20)], 0);
    const opened = ["p", "q", "r"].map((peer) => answer(peer, 460, { leastMs: 455 }));
    expect(times.late([answer("a", 450), ...opened], 2_000)).toBe(430);
    expect(times.late([answer("a", 450), ...opened], 4_000)).toBe(430);
  });

  it("stands for ten seconds after the last answer, then is unknown", () => {
    const times = new AnswerTimes();
    times.late([answer("a", 20)], 0);
    times.late([answer("a", 450)], 2_000);
    expect(times.late([], 12_000)).toBe(430);
    expect(times.late([], 12_001)).toBeUndefined();
  });
});

describe("Windows' own table of its network ports", () => {
  /** One `MIB_IF_ROW2` (netioapi.h), by the fields the app reads. */
  const port = (luid: number, flags: number, status: number, mac: string, received: number) => {
    const one = Buffer.alloc(1352);
    one.writeBigUInt64LE(BigInt(luid), 0);
    one.writeUInt32LE(mac.length / 2, 1056);
    one.write(mac, 1092, "hex");
    one.writeUInt8(flags, 1152);
    one.writeUInt32LE(status, 1156);
    one.writeBigUInt64LE(BigInt(received), 1208);
    one.writeBigUInt64LE(7n, 1280);
    return one;
  };

  it("counts hardware that is up once, without its filters, tunnels or a port that is down", () => {
    const rows = Buffer.concat([
      port(1, 0x01, 1, "0022483a1b2c", 5_000_000_000),
      // The faster card under a virtual computer's port, with the same bytes.
      port(2, 0x01, 1, "0022483a1b2c", 4_999_000_000),
      port(3, 0x03, 1, "0022483a1b2c", 9_000_000_000),
      port(4, 0x00, 1, "", 800),
      port(5, 0x01, 2, "0022483a1b2d", 900),
    ]);
    expect([...portsFromIfTable(rows)]).toEqual([
      ["0022483a1b2c", { received: 5_000_000_000, sent: 7 }],
    ]);
  });
});

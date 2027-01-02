import type { ComputerResourcesView, LinkFilledBy } from "@shared/resources";
import { describe, expect, it } from "vitest";
import { LinkNotice } from "./linkNotice";
import {
  fillsLink,
  LEAST_SPEED,
  type LinkFilled,
  type LinkReading,
  type LinkStretch,
  nextLinkStretch,
} from "./linkStretch";

// The approved plan of INF-24956, part 2. Rule: a crewmate is told of its download exactly when,
// over a whole minute of readings, answers came at least 100 ms late, the computer never said that
// nobody is there, more arrived than left, and its task took at least half of what arrived, in
// every ten seconds of it as over all of it; once
// for the download, across restarts; and never where one of the facts is unknown: a reading that
// misses one adds nothing, and more than ten seconds without a whole one starts the minute over
// (docs/helper/network-use.md).
// Bounded check: every order of five stretches of readings, a restart among them; a stretch is
// eight readings five seconds apart of one kind below. Two stretches pass the minute, so five
// reach a download told, a restart and the link full again.

const STEP = 5_000;
const FRESH = 10_000;
/** Each kind's lateness, the share of what arrives each of the task's downloads takes, what leaves, and who is there. */
const KINDS = {
  fills: { late: 430, first: 95, second: 0, leaves: 3, nobody: false },
  justFills: { late: 100, first: 50, second: 0, leaves: 99, nobody: false },
  another: { late: 430, first: 0, second: 95, leaves: 3, nobody: false },
  mostlyOthers: { late: 430, first: 10, second: 10, leaves: 3, nobody: false },
  inTime: { late: 99, first: 95, second: 0, leaves: 3, nobody: false },
  leaving: { late: 430, first: 95, second: 0, leaves: 100, nobody: false },
  nobodyThere: { late: 430, first: 95, second: 0, leaves: 3, nobody: true },
} as const;
type Kind = keyof typeof KINDS | "missing";
type Step = Kind | "restart";
/** `missing` misses a fact at every reading, `missesOne` only at its fourth. */
type Stretch = Step | "missesOne";

function orders<T>(kinds: readonly T[], length: number): T[][] {
  let all: T[][] = [[]];
  for (let i = 0; i < length; i++)
    all = all.flatMap((order) => kinds.map((kind) => [...order, kind]));
  return all;
}

const readings = (order: readonly Stretch[]): Step[] =>
  order.flatMap((kind) => {
    if (kind === "restart") return [kind];
    if (kind === "missesOne") return new Array<Step>(8).fill("fills").with(3, "missing");
    return new Array<Step>(8).fill(kind);
  });

const full = (kind: keyof typeof KINDS) => {
  const { late, leaves, nobody } = KINDS[kind];
  return late >= 100 && leaves < 100 && !nobody;
};

/**
 * The readings a crewmate is told at, counted from 1, and of which download. It goes back from
 * each reading over whole numbers, never by the code's own steps.
 */
function ruled(order: readonly Stretch[]): string[] {
  const all = readings(order);
  const told = new Map<string, number>();
  let named: string | undefined;
  let reading = 0;
  for (const [at, now] of all.entries()) {
    if (now === "restart") {
      named = undefined;
      continue;
    }
    reading += 1;
    const took = { first: 0, second: 0 };
    /** What its task took at each reading that adds to the minute, the newest first. */
    const parts: number[] = [];
    let over = 0;
    let earliest: "first" | "second" = "first";
    let later: Step | undefined;
    // Since the last whole reading, and whether one came after it.
    let without = 0;
    let whole = false;
    for (let back = at; back >= 0 && over < 60_000; back--) {
      const one = all[back];
      if (one === undefined || one === "restart" || (one !== "missing" && !full(one))) break;
      if (one === "missing") {
        without += 1;
        if ((whole ? without + 1 : without) * STEP > FRESH) break;
      } else {
        without = 0;
        whole = true;
      }
      if (one !== "missing" && later !== undefined && later !== "missing" && later !== "restart") {
        over += STEP;
        parts.push(KINDS[later].first + KINDS[later].second);
        took.first += KINDS[later].first;
        took.second += KINDS[later].second;
        if (KINDS[later].second && !KINDS[later].first) earliest = "second";
        else if (KINDS[later].first) earliest = "first";
      }
      later = one;
    }
    // Two readings five seconds apart are ten seconds.
    const under = parts.some((part, i) => part + (parts[i + 1] ?? 100) < 100);
    if (over < 60_000 || under || (took.first + took.second) * 2 < (over / STEP) * 100) {
      named = undefined;
      continue;
    }
    const larger =
      took.first === took.second ? earliest : took.first > took.second ? "first" : "second";
    named = named && took[named as "first"] > 0 ? named : larger;
    if (!told.has(named)) told.set(named, reading);
  }
  return [...told].map(([download, when]) => `${download}@${when}`);
}

/** What arrives in one step at 11.6 MB a second, the link of the plan's report. */
const ARRIVES = 58_000_000;

/** What a reading finds of a kind, one unknown fact after another where it misses. */
function computer() {
  let missed = 0;
  return (kind: Kind): LinkReading => {
    const { late, first, second, leaves, nobody } = KINDS[kind === "missing" ? "fills" : kind];
    const lost = kind === "missing" ? missed++ % 4 : undefined;
    const downloads = new Map(
      Object.entries({ first, second })
        .filter(([, share]) => share > 0)
        .map(([name, share]) => [name, { taskId: "voice", received: (ARRIVES / 100) * share }]),
    );
    return {
      received: lost === 0 ? undefined : ARRIVES,
      sent: lost === 1 ? undefined : (ARRIVES / 100) * leaves,
      lateMs: lost === 2 ? undefined : late,
      downloads: lost === 3 ? undefined : downloads,
      nobodyThere: nobody,
    };
  };
}

function viewOf(filled: LinkFilled | undefined): ComputerResourcesView {
  const filledBy: LinkFilledBy | undefined = filled && {
    taskId: filled.taskId,
    download: filled.download,
    receivedBytesPerSecond: Math.round(filled.bytesPerSecond),
    part: filled.part,
    lateMs: filled.lateMs,
    overMs: filled.overMs,
  };
  return {
    computers: [
      {
        computerId: null,
        label: "Mac mini",
        reading: {
          status: "fresh",
          ageMs: 0,
          observation: {
            epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
            sequence: 1,
            status: "sampled",
            sampleMs: 2000,
            cpu: { logicalCpus: 14, idleFraction: 0.72 },
            memory: { totalBytes: 48 * 1024 ** 3, freeBytes: 30 * 1024 ** 3 },
            network: {
              receivedBytesPerSecond: 11_600_000,
              sentBytesPerSecond: 1,
              ...(filledBy ? { filledBy } : {}),
            },
          },
        },
      },
    ],
  };
}

describe("a download that fills the link", () => {
  it("tells its crewmate exactly when the rule says, once for each, over all 100,000 orders", () => {
    const all = orders<Stretch>(
      [...(Object.keys(KINDS) as Kind[]), "missing", "missesOne", "restart"],
      5,
    );
    expect(all).toHaveLength(100_000);
    const wrong: unknown[] = [];
    let heard = 0;
    for (const order of all) {
      const kept = new Set<string>();
      const told: string[] = [];
      let reading = 0;
      const start = () =>
        new LinkNotice({
          open: () => true,
          woken: (_task, once) => kept.has(once),
          steer: (_task, { once }) => {
            if (once) kept.add(once);
            told.push(`${once?.split(":")[2]}@${reading}`);
          },
        });
      let notice = start();
      const read = computer();
      let stretch: LinkStretch | undefined;
      let filled: LinkFilled | undefined;
      let clock = 0;
      for (const one of readings(order)) {
        if (one === "restart") {
          stretch = filled = undefined;
          notice = start();
          continue;
        }
        reading += 1;
        clock += STEP;
        stretch = nextLinkStretch(stretch, read(one), clock);
        filled = fillsLink(stretch, filled);
        notice.observe(viewOf(filled));
      }
      const rule = ruled(order);
      heard += rule.length;
      if (told.join() !== rule.join() && wrong.length < 3) wrong.push({ order, told, rule });
    }
    expect(wrong).toEqual([]);
    expect(heard).toBeGreaterThan(0);
  });

  it("names nobody under the speed a download that gives way always keeps", () => {
    const at = (speed: number) => {
      let stretch: LinkStretch | undefined;
      for (let clock = 0; clock <= 60_000; clock += STEP)
        stretch = nextLinkStretch(
          stretch,
          {
            received: speed * 5,
            sent: 0,
            lateMs: 430,
            nobodyThere: false,
            downloads: new Map([["first", { taskId: "voice", received: speed * 5 }]]),
          },
          clock,
        );
      return fillsLink(stretch)?.taskId;
    };
    expect([at(LEAST_SPEED), at(LEAST_SPEED - 1)]).toEqual(["voice", undefined]);
  });
});

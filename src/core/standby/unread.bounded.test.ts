import { chmodSync, existsSync, rmSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { PLACED_COPY_CHUNK_BYTES } from "@shared/work";
import { describe, expect, it, vi } from "vitest";
import { copyOn, home, read, until } from "../../../tests/helpers/unreadHome";
import { readStandbyState } from "./keeper";

/**
 * Intent: #2900. A file the home could not read was hidden: its copy read in
 * sync without it, and a later change that could not be read deleted the
 * copy's good version (docs/devices.md, "A file the home cannot read").
 *
 * The rule, over a real home's stream and a real copy: whatever order a file
 * is written, refused, opened, removed and copied whole in, the copy holds it
 * as the home does, or keeps the last version it read and names it; it names
 * nothing else, and it reads in sync only while it names nothing.
 */

// The case over every order took 34.7 s at its fastest (Mac); five times that, rounded up to a whole 5 s.
vi.setConfig({ testTimeout: 175_000 });

/** Each kind of place the record holds: what is refused, and the file whose content is followed. */
const KINDS = [
  { kind: "small", refused: "crewmates/t1/small.txt", file: "crewmates/t1/small.txt", size: 0 },
  {
    kind: "large",
    refused: "crewmates/t1/large.bin",
    file: "crewmates/t1/large.bin",
    size: PLACED_COPY_CHUNK_BYTES + 1,
  },
  {
    kind: "named as a database",
    refused: "crewmates/t1/plain.db",
    file: "crewmates/t1/plain.db",
    size: 0,
  },
  { kind: "folder", refused: "crewmates/t1/shut", file: "crewmates/t1/shut/inner.txt", size: 0 },
] as const;

const OPS = ["write", "refuse", "open", "remove", "full copy"] as const;
type Op = (typeof OPS)[number];
const STEPS = 3;

const orders = (length: number): Op[][] =>
  length === 0 ? [[]] : orders(length - 1).flatMap((order) => OPS.map((op) => [...order, op]));

// A mode refuses no one on Windows, and never the system's own administrator.
const refuses = process.platform !== "win32" && process.getuid?.() !== 0;

describe.skipIf(!refuses)("a file the home cannot read", () => {
  it(`keeps its last good version and is named, over every order of ${STEPS} steps for every kind of file`, async () => {
    // A full copy is taken as the home starts anew, and while it runs and remembers each file.
    const cases = orders(STEPS).flatMap((order) =>
      order.includes("full copy")
        ? [
            { order, anew: true },
            { order, anew: false },
          ]
        : [{ order, anew: true }],
    );
    const run = async ({ order, anew }: { order: Op[]; anew: boolean }): Promise<void> => {
      const at = home();
      const copy = copyOn("one");
      const now = KINDS.map((each) => ({
        ...each,
        home: null as string | null,
        refusedNow: false,
        copied: null as string | null,
      }));
      let version = 0;
      const mode = (each: (typeof now)[number], open: boolean) =>
        chmodSync(at.abs(each.refused), open ? 0o700 : 0o000);
      const write = () => {
        version++;
        for (const each of now) {
          if (each.refusedNow) mode(each, true);
          each.home = `version ${version}`.padEnd(each.size, ".");
          at.put(each.file, each.home);
          if (each.refusedNow) mode(each, false);
        }
      };
      write();
      let stream = at.start([copy]);
      const settled = (step: string) => {
        const view = at.views.get("one");
        const named = view?.unread?.paths ?? [];
        const missing: string[] = [];
        for (const each of now) {
          const there = read(join(copy.at, ...each.file.split("/")));
          const isNamed = named.includes(each.refused) || named.includes(each.file);
          // One the home cannot read is named even where the copy's version is the same.
          const held = each.refusedNow
            ? isNamed && (there === each.home || there === each.copied)
            : !isNamed && there === each.home;
          if (!held) missing.push(each.kind);
        }
        if (named.length !== (view?.unread?.count ?? 0)) missing.push("the count");
        if ((view?.state === "in-sync") !== (named.length === 0)) missing.push("the state");
        if (JSON.stringify(readStandbyState(copy.workDir).unread) !== JSON.stringify(view?.unread))
          missing.push("what the copy itself names");
        return missing.length
          ? `${order.join(", ")}${anew ? "" : ", while it runs"}; at ${step}: ${missing.join(", ")} ${JSON.stringify(view)}`
          : null;
      };
      const check = async (step: string) => {
        await at.carried(stream, [copy]);
        await vi.waitFor(() => expect(settled(step)).toBeNull(), { interval: 5, timeout: 15_000 });
        for (const each of now)
          if (!each.refusedNow) each.copied = read(join(copy.at, ...each.file.split("/")));
      };
      try {
        await check("the start");
        for (const [index, op] of order.entries()) {
          if (op === "write") write();
          if (op === "full copy") {
            if (anew) {
              stream.dispose();
              stream = at.start([copy]);
            } else (stream as unknown as { restartStream: () => void }).restartStream();
          }
          for (const each of now) {
            if (op === "refuse" && each.home !== null) {
              mode(each, false);
              each.refusedNow = true;
            }
            if (op === "open" && each.refusedNow) {
              mode(each, true);
              each.refusedNow = false;
            }
            if (op === "remove" && each.home !== null) {
              if (each.refusedNow) mode(each, true);
              rmSync(at.abs(each.refused), { recursive: true });
              each.home = null;
              each.refusedNow = false;
            }
          }
          await check(`step ${index + 1}, ${op}`);
        }
        // Once everything opens, the copy is whole again and says so.
        for (const each of now)
          if (each.refusedNow) {
            mode(each, true);
            each.refusedNow = false;
          }
        await check("the end");
        expect(at.views.get("one")?.state, order.join(", ")).toBe("in-sync");
      } finally {
        stream.dispose();
        for (const each of now) if (each.refusedNow) mode(each, true);
      }
    };
    const waiting = [...cases];
    await Promise.all(
      Array.from({ length: 16 }, async () => {
        for (let next = waiting.shift(); next; next = waiting.shift()) await run(next);
      }),
    );
  });

  it("a computer taking its first full copy lacks what could not be read and names it, and gets it once it opens though its size and time never changed", async () => {
    const at = home();
    const copy = copyOn("one");
    const when = new Date(Date.now() - 60_000);
    for (const each of KINDS) {
      at.put(each.file, "x".repeat(each.size || 5));
      utimesSync(at.abs(each.file), when, when);
      chmodSync(at.abs(each.refused), 0o000);
    }
    const stream = at.start([copy]);
    await until(() => at.views.get("one")?.unread?.count === KINDS.length, "every file named");
    expect(at.views.get("one")).toMatchObject({
      state: "catching-up",
      unread: { paths: KINDS.map((each) => each.refused).sort() },
    });
    for (const each of KINDS) expect(existsSync(join(copy.at, each.file)), each.kind).toBe(false);
    for (const each of KINDS) chmodSync(at.abs(each.refused), 0o700);
    await stream.rescan();
    stream.flush();
    await until(() => at.views.get("one")?.state === "in-sync", "in sync");
    for (const each of KINDS) {
      expect(read(join(copy.at, each.file)), each.kind).toBe("x".repeat(each.size || 5));
      expect(Math.round(statSync(at.abs(each.file)).mtimeMs)).toBe(when.getTime());
    }
  });

  it("a file that opens again reaches the copy by itself, with no look over the record", async () => {
    const at = home();
    const copy = copyOn("one");
    at.put("crewmates/t1/small.txt", "first");
    const stream = at.start([copy]);
    await at.carried(stream, [copy]);
    at.put("crewmates/t1/small.txt", "second");
    chmodSync(at.abs("crewmates/t1/small.txt"), 0o000);
    await at.carried(stream, [copy]);
    await until(() => at.views.get("one")?.unread?.count === 1, "the file named");
    const looks = vi.spyOn(stream, "rescan");
    chmodSync(at.abs("crewmates/t1/small.txt"), 0o600);
    await until(() => at.views.get("one")?.state === "in-sync", "in sync by itself");
    expect(looks).not.toHaveBeenCalled();
    expect(read(join(copy.at, "crewmates", "t1", "small.txt"))).toBe("second");
  });

  it("a copy whose version cannot hear of it still reads as lacking the file at home", async () => {
    const at = home();
    const copy = copyOn("one");
    const dropped: unknown[] = [];
    copy.heard = (_channel, order) => {
      if (order?.unread) dropped.push(order.unread);
      delete order?.keep;
      delete order?.unread;
    };
    at.put("crewmates/t1/small.txt", "first");
    chmodSync(at.abs("crewmates/t1/small.txt"), 0o000);
    at.start([copy]);
    await until(
      () => at.views.get("one")?.unread?.paths[0] === "crewmates/t1/small.txt",
      "the file named",
    );
    expect(at.views.get("one")?.state).toBe("catching-up");
    chmodSync(at.abs("crewmates/t1/small.txt"), 0o600);
    await until(() => at.views.get("one")?.state === "in-sync", "in sync");
    expect(dropped.length).toBeGreaterThan(0);
  });
});

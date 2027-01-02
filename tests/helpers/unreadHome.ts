/**
 * A home's real standby stream and the copies real keepers hold of it, over
 * scratch folders, for the tests of a file the home cannot read
 * (docs/devices.md, "A file the home cannot read"). The record is watched as
 * the app watches it on each system: on Linux from a thread, since Node's watch
 * there throws past every handler at a folder it may not enter.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { StandbyOrderChannel, StandbyView } from "@shared/standby";
import Database from "better-sqlite3";
import { expect, onTestFinished, vi } from "vitest";
import { DeviceOutOfReachError } from "../../src/core/connection/connection";
import { STANDBY_COPY, STANDBY_DIR, StandbyKeeper } from "../../src/core/standby/keeper";
import { StandbyStream } from "../../src/core/standby/stream";
import { scratchDir } from "./scratchDirs";

export type Copy = {
  id: string;
  keeper: StandbyKeeper;
  at: string;
  workDir: string;
  /** Hears each order, as its version would have read it. */
  heard?: (channel: string, order: Record<string, unknown> | undefined) => void;
};

export function copyOn(id: string): Copy {
  const workDir = scratchDir(`infinitary-unread-${id}-`);
  return {
    id,
    workDir,
    keeper: new StandbyKeeper({ workDir, log: () => {} }),
    at: join(workDir, STANDBY_DIR, STANDBY_COPY),
  };
}

export function home() {
  const userData = scratchDir("infinitary-unread-home-");
  const db = new Database(join(userData, "firstmate.db"));
  db.pragma("journal_mode = WAL");
  db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT)");
  mkdirSync(join(userData, "crewmates", "t1"), { recursive: true });
  onTestFinished(() => void db.close());
  const views = new Map<string, StandbyView>();
  const log: string[] = [];
  /** The home's stream, as it starts anew: a copy it meets takes a full copy. */
  const start = (copies: Copy[]) => {
    const stream = new StandbyStream({
      userData,
      claudeDir: null,
      stagingDir: join(scratchDir("infinitary-unread-staging-"), "standby-stream"),
      pagesDatabases: () => [{ path: "firstmate.db", connection: () => db }],
      ask: async (deviceId, channel, args) => {
        const there = copies.find((each) => each.id === deviceId);
        if (!there) throw new DeviceOutOfReachError();
        const order = JSON.parse(JSON.stringify(args));
        there.heard?.(channel, order[0]);
        return JSON.parse(
          JSON.stringify(await there.keeper.answer(channel as StandbyOrderChannel, order)),
        );
      },
      inReach: () => true,
      speaksCopy: () => true,
      speaksPacks: () => true,
      onReach: () => () => {},
      emit: (next) => {
        views.clear();
        for (const view of next) views.set(view.deviceId, view);
      },
      log: (line) => log.push(line),
    });
    onTestFinished(() => stream.dispose());
    stream.start();
    for (const copy of copies) stream.name(copy.id, true);
    return stream;
  };
  const abs = (path: string) => join(userData, ...path.split("/"));
  const put = (path: string, content: string | Buffer) => {
    mkdirSync(dirname(abs(path)), { recursive: true });
    writeFileSync(abs(path), content);
  };
  let marks = 0;
  /** Everything saved before this has reached the copies, or was named as unread. */
  const carried = async (stream: StandbyStream, copies: Copy[]) => {
    const mark = `mark ${++marks}`;
    put("crewmates/t1/mark.txt", mark);
    await stream.rescan();
    stream.flush();
    await until(
      () =>
        copies.every((copy) => read(join(copy.at, "crewmates", "t1", "mark.txt")) === mark) &&
        copies.every((copy) =>
          ["in-sync", "catching-up"].includes(views.get(copy.id)?.state ?? ""),
        ),
      `${mark}: ${JSON.stringify([...views.values()])} ${log.slice(-5).join("; ")}`,
    );
  };
  return { userData, views, log, start, abs, put, carried };
}

export const until = (check: () => boolean, what: string): Promise<void> =>
  vi.waitFor(() => expect(check(), `timed out waiting for ${what}`).toBe(true), {
    interval: 5,
    timeout: 30_000,
  });

export const read = (abs: string): string | null =>
  existsSync(abs) ? readFileSync(abs, "utf8") : null;

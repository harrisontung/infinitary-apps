import type { HomeAtAnswer, HomeAtOptions } from "@shared/homeAt";
import type { JoinAtAnswer } from "@shared/joinByAddress";
import type { SetUpRun } from "@shared/setUpRun";
import { describe, expect, it } from "vitest";
import { type SetUpEngine, SetUpRuns } from "./setUpRun";

/**
 * The one setup of a first mate on another computer the program holds
 * (docs/first-launch.md, "Setting it up from here"), over a sign-in that
 * answers as each test says.
 */

const AT = "sam@studio";
const LINE = "ED25519 SHA256:test";
const STARTED: HomeAtAnswer = {
  started: true,
  address: AT,
  name: "studio",
  lingerOff: false,
  waitsForLogin: false,
  private: true,
};
const JOIN: JoinAtAnswer = { asks: "join", runsWork: false, alsoPrivate: false };

const settle = () => new Promise<void>((done) => setImmediate(done));

function setup(engine: Partial<SetUpEngine> = {}) {
  const pending: ((answer: HomeAtAnswer) => void)[] = [];
  const at = {
    asked: [] as [string, HomeAtOptions][],
    cancelled: [] as string[],
    ready: [] as string[],
    drawn: [] as (SetUpRun | null)[],
    focused: true,
    offered: true,
    time: 0,
  };
  const runs = new SetUpRuns({
    engine: () =>
      at.offered
        ? {
            homeAt: (address, options) => {
              at.asked.push([address, options]);
              return new Promise((done) => pending.push(done));
            },
            cancelHomeAt: (address) => at.cancelled.push(address),
            ask: async () => JOIN,
            join: async () => ({ ok: true, firstMate: "studio-id" }),
            ...engine,
          }
        : null,
    nameOfHome: (pin, own) => (own ? "Mac mini" : pin === "kept" ? "MacBook Pro" : null),
    changed: (run) => at.drawn.push(run),
    ready: (run) => at.ready.push(run.firstMate),
    focused: () => at.focused,
    now: () => at.time,
    wait: async (ms) => {
      at.time += ms;
      await settle();
    },
  });
  const id = () => runs.current()?.id ?? "";
  const answer = async (said: HomeAtAnswer) => {
    await settle();
    pending.shift()?.(said);
    await settle();
  };
  const start = (address = AT) => runs.ask({ do: "start", address });
  return { at, runs, id, answer, start, pending };
}

describe("a setup the program holds", () => {
  it("asks each question once, keeps the yeses for later steps and the password for one", async () => {
    const { at, runs, id, answer, start } = setup();
    expect(start()).toBe(true);
    await answer({ asks: "confirm", address: AT, line: LINE });
    expect(runs.current()).toMatchObject({ at: "key", line: LINE });
    runs.ask({ do: "key", run: id(), line: LINE });
    await answer({ asks: "password", address: AT, methods: null } as unknown as HomeAtAnswer);
    runs.ask({ do: "password", run: id(), password: "once" });
    await answer({ asks: "account", address: AT, name: "studio" });
    expect(JSON.stringify(at.drawn)).not.toContain("once");
    runs.ask({ do: "account", run: id() });
    await settle();
    expect(at.asked.map(([, options]) => options)).toEqual([
      { finds: true },
      { finds: true, confirm: LINE },
      { finds: true, confirm: LINE, password: "once" },
      { finds: true, confirm: LINE, account: true },
    ]);
  });

  it("takes no answer meant for another question or another run, and no second run meanwhile", async () => {
    const { runs, id, answer, start } = setup();
    start();
    const first = id();
    expect(start("kim@box")).toBe(false);
    expect(runs.ask({ do: "key", run: first, line: LINE })).toBe(false);
    await answer({ asks: "confirm", address: AT, line: LINE });
    expect(runs.ask({ do: "password", run: first, password: "x" })).toBe(false);
    expect(start("kim@box")).toBe(true);
    expect(runs.ask({ do: "key", run: first, line: LINE })).toBe(false);
    expect(runs.current()).toMatchObject({ at: "working", address: "kim@box" });
  });

  it("starts a run only once the one left before it ended its step", async () => {
    const { at, runs, id, answer, start } = setup();
    start();
    await settle();
    runs.ask({ do: "leave", run: id() });
    await settle();
    expect(at.cancelled).toEqual([AT]);
    expect(runs.current()).toBeNull();
    start();
    await settle();
    expect(at.asked).toHaveLength(1);
    await answer({ refused: "cancelled", step: "sign-in" });
    expect(at.asked).toHaveLength(2);
    expect(runs.current()).toMatchObject({ at: "working" });
  });

  it("names the kept first mate the account works for, and no pin", async () => {
    for (const [found, worksFor] of [
      [{ home: "kept" }, "MacBook Pro"],
      [{ home: "mine", own: true }, "Mac mini"],
      [{ home: "elsewhere" }, undefined],
    ] as const) {
      const { runs, answer, start } = setup();
      start();
      await answer({ refused: "already-joined", step: "look", name: "studio", ...found });
      const run = runs.current();
      if (run?.at !== "stopped" || run.why.of !== "setup") throw new Error("Not stopped.");
      expect(run.why.refused.worksFor).toBe(worksFor);
      expect(JSON.stringify(run)).not.toContain(found.home);
    }
  });

  it("ends kept and ready, and notifies unless a window in front draws it", async () => {
    for (const [watched, focused, notifies] of [
      [true, true, false],
      [true, false, true],
      [false, true, true],
    ] as const) {
      const { at, runs, answer, start } = setup();
      at.focused = focused;
      runs.ask({ do: "watch", on: watched });
      start();
      await answer(STARTED);
      await settle();
      expect(runs.current()).toMatchObject({ at: "ready", firstMate: "studio-id" });
      expect(at.ready).toEqual(notifies ? ["studio-id"] : []);
      // Shown or left, it has nothing more to say.
      runs.over("another");
      expect(runs.current()).not.toBeNull();
      runs.over("studio-id");
      expect(runs.current()).toBeNull();
    }
  });

  it("ends with nothing more to press where the window went straight on to it", async () => {
    const { at, runs, answer, start } = setup({ join: async () => ({ ok: true }) });
    start();
    await answer(STARTED);
    await settle();
    expect(runs.current()).toBeNull();
    expect(at.ready).toEqual([]);
  });

  it("waits for it to open there for a minute, then says it started and did not open", async () => {
    const { at, runs, answer, start } = setup({ ask: async () => ({ refused: "not-open" }) });
    start();
    await answer(STARTED);
    await expect.poll(() => runs.current()?.at).toBe("stopped");
    expect(at.time).toBe(60_000);
    expect(runs.current()).toMatchObject({
      step: "connect",
      why: { of: "not-open" },
      started: STARTED,
    });
  });

  it("keeps asking one still opening there, which holds its lock before its door answers", async () => {
    const said: JoinAtAnswer[] = [{ refused: "not-open" }, { refused: "too-old" }, JOIN];
    const { at, runs, answer, start } = setup({ ask: async () => said.shift() ?? JOIN });
    start();
    await answer(STARTED);
    await expect.poll(() => runs.current()?.at).toBe("ready");
    expect(at.time).toBe(4_000);
  });

  it("asks for another link while the first mate there answers before it can be reached", async () => {
    let tries = 0;
    const { at, runs, answer, start } = setup({
      join: async () =>
        ++tries < 3 ? { ok: false, refused: "unreachable" } : { ok: true, firstMate: "studio-id" },
    });
    start();
    await answer(STARTED);
    await expect.poll(() => runs.current()?.at).toBe("ready");
    expect(at.time).toBe(4_000);
  });

  it("stops soon when it stays out of reach, and at once for any other refusal", async () => {
    const stopped = async (refused: "unreachable" | "expired") => {
      const { at, runs, answer, start } = setup({ join: async () => ({ ok: false, refused }) });
      start();
      await answer(STARTED);
      await expect.poll(() => runs.current()?.at).toBe("stopped");
      expect(runs.current()).toMatchObject({ why: { of: "join", refused } });
      return at.time;
    };
    expect(await stopped("unreachable")).toBe(16_000);
    expect(await stopped("expired")).toBe(0);
  });

  it("quits at the next step, asking the setup there to stop", async () => {
    const { at, runs, start, pending } = setup();
    start();
    await settle();
    let closed = false;
    const closing = runs.close().then(() => {
      closed = true;
    });
    await settle();
    expect(at.cancelled).toEqual([AT]);
    expect(closed).toBe(false);
    pending.shift()?.({ refused: "cancelled", step: "send" });
    await closing;
    expect(runs.current()).toBeNull();
  });

  it("says it started nothing where nothing here may sign in now", () => {
    const { at, runs, start } = setup();
    at.offered = false;
    expect(start()).toBe(false);
    expect(runs.current()).toBeNull();
  });
});

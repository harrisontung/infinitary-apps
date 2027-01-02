import { expect, it } from "vitest";
import { deferred } from "../../tests/helpers/deferred";
import { BackgroundWork, background, runsWithTheApp } from "./background";

/** Every order of `items`. */
const orders = <T>(items: readonly T[]): T[][] =>
  items.length === 0
    ? [[]]
    : items.flatMap((item, at) =>
        orders([...items.slice(0, at), ...items.slice(at + 1)]).map((rest) => [item, ...rest]),
      );

/** Lets every promise already settled run what waits on it. */
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

/*
 * The rule: `settled` never answers while a piece is running, whichever order
 * the pieces end in, whether each ends well or fails, and though a piece
 * begins another as it ends; and it always answers once the last one ended.
 * Bounded: every order of three pieces, each ending well or failing, with
 * each set of them beginning one more as it ends, in a group and its owner.
 */
it("answers that all has ended only when it has, for every order, outcome and later piece", async () => {
  let cases = 0;
  const wrong: string[] = [];
  for (const order of orders([0, 1, 2]))
    for (let fails = 0; fails < 8; fails += 1)
      for (let begins = 0; begins < 8; begins += 1) {
        cases += 1;
        const named = `${order.join("")} fails ${fails} begins ${begins}`;
        const all = new BackgroundWork();
        const group = new BackgroundWork(all);
        let running = 0;
        const later: (() => void)[] = [];
        const gates = [0, 1, 2].map(() => deferred<void>());
        gates.forEach((gate, piece) => {
          running += 1;
          const work = gate.promise.finally(() => {
            running -= 1;
            if (!(begins & (1 << piece))) return;
            running += 1;
            const next = deferred<void>();
            later.push(next.resolve);
            group.start(
              "later",
              next.promise.then(() => {
                running -= 1;
              }),
            );
          });
          // A kept piece's failure is its caller's, who takes it here.
          group.keep("piece", work).catch(() => {});
        });
        const answered: string[] = [];
        for (const [name, owner] of [
          ["group", group],
          ["all", all],
        ] as const)
          void owner.settled().then(() => {
            answered.push(name);
            if (running > 0) wrong.push(`${named}: ${name} answered with ${running} running`);
          });
        for (const piece of order) {
          if (fails & (1 << piece)) gates[piece]?.reject(new Error("the piece failed"));
          else gates[piece]?.resolve();
          await turn();
        }
        for (const end of later) {
          if (answered.length > 0) wrong.push(`${named}: answered before a later piece ended`);
          end();
          await turn();
        }
        if (answered.sort().join() !== "all,group") wrong.push(`${named}: ${answered} answered`);
        if (group.running().length + all.running().length > 0) wrong.push(`${named}: kept a piece`);
      }
  expect(wrong).toEqual([]);
  expect(cases).toBe(6 * 8 * 8);
}, 20_000);

it("waits for every piece begun before the call alone where asked, and never for work that runs with the app", async () => {
  const work = new BackgroundWork();
  const [first, second, later] = [deferred<void>(), deferred<void>(), deferred<void>()];
  work.start("first", first.promise);
  work.start("second", second.promise);
  let ended = false;
  const before = work.begunSettled().then(() => {
    ended = true;
  });
  work.start("later", later.promise);
  first.resolve();
  await turn();
  expect(ended).toBe(false);
  second.resolve();
  await before;
  expect(work.running().map(({ name }) => name)).toEqual(["later"]);
  later.resolve();
  await work.settled();

  const held = background.running().length;
  runsWithTheApp("a watch", new Promise(() => {}));
  expect(background.running()).toHaveLength(held);
});

it("reports a started piece's failure as a bare void call does, also while someone waits", async () => {
  const heard: unknown[] = [];
  const others = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", (reason) => heard.push(reason));
  try {
    const work = new BackgroundWork();
    const failure = new Error("the disk is full");
    work.start("save", Promise.reject(failure));
    await work.settled();
    await turn();
    expect(heard).toEqual([failure]);
  } finally {
    process.removeAllListeners("unhandledRejection");
    for (const listener of others) process.on("unhandledRejection", listener);
  }
});

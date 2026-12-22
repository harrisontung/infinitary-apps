/**
 * The rule behind one wake per computer for a lost connection (docs/inbox.md,
 * "A computer that cannot reach the provider"; the captain's "Start a task now
 * to build it" on the session audit's finding 3): on each computer, the first
 * failure to reach the provider after a turn there went through is the only
 * one told, and the first turn there that goes through after it is told once,
 * naming every other task that failed there meanwhile, whose own recoveries
 * then wake nobody. A bounded check: every sequence of up to four events over
 * three tasks and two computers runs on the real `ComputerOutages`.
 */
import { describe, expect, it } from "vitest";
import { ComputerOutages } from "./computerOutages";

type Event =
  | { kind: "fail"; computer: string; task: string; retrying: boolean }
  | { kind: "answer"; computer: string; task: string };

const COMPUTERS = ["home", "laptop"];
const TASKS = ["t1", "t2", "t3"];
const EVENTS: Event[] = COMPUTERS.flatMap((computer) =>
  TASKS.flatMap((task) => [
    { kind: "fail" as const, computer, task, retrying: true },
    { kind: "fail" as const, computer, task, retrying: false },
    { kind: "answer" as const, computer, task },
  ]),
);
const BOUND = 4;

function* sequences(length: number): Generator<Event[]> {
  if (length === 0) {
    yield [];
    return;
  }
  for (const head of sequences(length - 1)) for (const event of EVENTS) yield [...head, event];
}

describe("one wake per computer for a lost connection", () => {
  it(`holds for every sequence of up to ${BOUND} failures and answers`, () => {
    let cases = 0;
    for (let length = 1; length <= BOUND; length++)
      for (const sequence of sequences(length)) {
        cases++;
        const outages = new ComputerOutages();
        // What the rule says, from the events alone: the tasks failed on each
        // computer since its last answer, in order, and who a back wake named.
        const down = new Map<string, Map<string, boolean>>();
        const named = new Set<string>();
        for (const event of sequence) {
          const failed = down.get(event.computer);
          if (event.kind === "fail") {
            const { first } = outages.failed(event.computer, event.task, event.retrying);
            expect(first, JSON.stringify(sequence)).toBe(failed === undefined);
            const now = failed ?? new Map<string, boolean>();
            now.set(event.task, event.retrying || now.get(event.task) === true);
            down.set(event.computer, now);
            named.delete(event.task);
          } else {
            const answer = outages.answered(event.computer, event.task);
            if (failed === undefined) {
              expect(answer.ended, JSON.stringify(sequence)).toBeUndefined();
              expect(answer.spokenFor, JSON.stringify(sequence)).toBe(named.has(event.task));
            } else {
              const others = [...failed]
                .filter(([task]) => task !== event.task)
                .map(([id, retrying]) => ({ id, retrying }));
              expect(answer.ended, JSON.stringify(sequence)).toEqual(others);
              expect(answer.spokenFor, JSON.stringify(sequence)).toBe(true);
              for (const { id } of others) named.add(id);
              down.delete(event.computer);
            }
            named.delete(event.task);
          }
          for (const task of TASKS) {
            const quiet = [...down.values()].some(
              (failed) => failed.has(task) && [...failed.keys()][0] !== task,
            );
            expect(outages.quiet(task), `${task} ${JSON.stringify(sequence)}`).toBe(quiet);
          }
        }
      }
    expect(cases).toBe(18 + 18 ** 2 + 18 ** 3 + 18 ** 4);
  });
});

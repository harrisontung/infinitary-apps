/**
 * Which tasks a yes reaches, checked over every way two or three tasks can
 * be related (INF-3170 piece 2's carry, and INF-15656's finding 2, the
 * captain's pick "Also the parts its approved plan files"). The rule: a yes
 * given on one task is served on another only when the other does its work
 * again (a takeover, a retry, a stronger-model move) or is a part its
 * approved plan's filing recorded, through any chain of these; never the
 * other way and never to a build that only names the plan as its basis. A
 * follow-up is a graph link this reader never follows, so
 * `planPartYeses.test.ts` checks it through the app's own door.
 *
 * Bound: every chain of one or two hops between the reader and the task
 * holding the yes, each hop one of the relations below in either direction.
 * The reader stands in for `TaskCapture.handedOver` and
 * `TaskGraph.escalatedFrom` over plain records; the real readers are
 * exercised through the app's own doors in `planPartYeses.test.ts` and
 * `captainAllowances.test.ts`.
 */
import { describe, expect, it } from "vitest";
import type { TaskRecord } from "../storage/taskRecords";
import { alreadyAllowed } from "./alreadyAllowed";

/** How the later task of a hop relates to the earlier one, as the record stores it. */
const RELATIONS = {
  "replaced-by": true,
  "retry-of": true,
  escalated: true,
  "approved-part": true,
  "basis-only": false,
  "basis-of-another-filing": false,
} as const;
type Relation = keyof typeof RELATIONS;
const KINDS = Object.keys(RELATIONS) as Relation[];
const BASIS: readonly Relation[] = ["approved-part", "basis-only", "basis-of-another-filing"];

/** One hop between neighbouring tasks; `readerSide` says the later task is the one nearer the reader. */
type Hop = { kind: Relation; readerSide: boolean };

function world(hops: readonly Hop[]) {
  const ids = hops.map((_, n) => `t${n}`).concat(`t${hops.length}`);
  const handed = new Map<string, string[]>();
  const escalated = new Map<string, string[]>();
  const basis = new Map<string, string>();
  const filed = new Map<string, Record<string, string>>();
  hops.forEach((hop, n) => {
    const [later, earlier] = hop.readerSide
      ? [ids[n] as string, ids[n + 1] as string]
      : [ids[n + 1] as string, ids[n] as string];
    const add = (map: Map<string, string[]>) =>
      map.set(later, [...(map.get(later) ?? []), earlier]);
    if (hop.kind === "replaced-by" || hop.kind === "retry-of") add(handed);
    if (hop.kind === "escalated") add(escalated);
    if (BASIS.includes(hop.kind)) basis.set(later, earlier);
    if (hop.kind === "approved-part")
      filed.set(earlier, { ...filed.get(earlier), [`part-${later}`]: later });
    if (hop.kind === "basis-of-another-filing")
      filed.set(earlier, { ...filed.get(earlier), "part-other": "elsewhere" });
  });
  const holder = ids.at(-1) as string;
  const records = new Map(
    ids.map((id) => {
      const tasks = filed.get(id);
      const record = {
        id,
        key: `INF-${id}`,
        title: `Task ${id}`,
        shape: basis.has(id) ? { basis: basis.get(id) } : null,
        delivery: {
          ...(id === holder
            ? {
                captainAllowances: [
                  { words: "Yes", covers: "One lab copy", card: "card-yes", at: 1 },
                ],
              }
            : {}),
          ...(tasks
            ? {
                requiredActionOffer: {
                  cardId: `plan-${id}`,
                  offerId: "o",
                  actions: [],
                  chain: {
                    parts: Object.keys(tasks).map((part) => ({ id: part, needs: [] })),
                    stepNeeds: {},
                    filed: {
                      at: 1,
                      tasks,
                      changes: [],
                      parts: Object.keys(tasks).map((part) => ({ id: part, needs: [] })),
                    },
                  },
                },
              }
            : {}),
        },
      };
      return [id, record as unknown as TaskRecord];
    }),
  );
  const reader = {
    get: (id: string) => records.get(id),
    byKey: (key: string) => [...records.values()].find((record) => record.key === key),
    graph: { escalatedFrom: (id: string) => escalated.get(id) ?? [], ancestors: () => [] },
    capture: { handedOver: (id: string) => handed.get(id) ?? [], card: () => undefined },
  };
  return { reader, reading: records.get("t0") as TaskRecord };
}

function chains(length: number): Hop[][] {
  if (length === 0) return [[]];
  return chains(length - 1).flatMap((rest) =>
    KINDS.flatMap((kind) => [true, false].map((readerSide) => [{ kind, readerSide }, ...rest])),
  );
}

/** A task's basis names one task, so a chain giving the middle task two is no real record. */
const possible = (hops: readonly Hop[]) =>
  !hops.some(
    (hop, n) =>
      n > 0 &&
      BASIS.includes(hop.kind) &&
      hop.readerSide &&
      BASIS.includes(hops[n - 1]?.kind as Relation) &&
      !hops[n - 1]?.readerSide,
  );

describe("the tasks a yes reaches", () => {
  const cases = [...chains(1), ...chains(2)].filter(possible);

  it("checks every chain of one or two hops", () => {
    expect(cases.length).toBe(12 + 12 * 12 - 3 * 3);
  });

  it.each(
    cases.map(
      (hops) =>
        [
          hops.map((hop) => `${hop.kind}${hop.readerSide ? "" : " (reversed)"}`).join(" then "),
          hops,
        ] as const,
    ),
  )("%s", (_, hops) => {
    const { reader, reading } = world(hops);
    const reaches = hops.every((hop) => hop.readerSide && RELATIONS[hop.kind]);
    expect(alreadyAllowed(reader, reading).allowances.map((entry) => entry.card)).toEqual(
      reaches ? ["card-yes"] : [],
    );
  });
});

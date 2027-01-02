import { expect, it } from "vitest";
import { recurringLimitUse } from "../scripts/batch-limit-use.ts";

it("names a test only with passing readings over 45% in at least two of the latest three batches", () => {
  const file = "tests/batch-limit-use.test.ts";
  const states = ["absent", "unmeasured", "failed", "44", "45", "46", "repeat"] as const;
  const report = (state: (typeof states)[number], fullName = "a timed test", name = file) => ({
    testResults: [
      {
        name: `/runner/checkout/${name}`,
        assertionResults:
          state === "absent"
            ? []
            : Array.from({ length: state === "repeat" ? 2 : 1 }, (_, index) => ({
                fullName,
                status: state === "failed" ? "failed" : "passed",
                meta:
                  state === "unmeasured"
                    ? undefined
                    : {
                        infinitaryLimitUse: {
                          usedMs: state === "repeat" ? 47 + index : Number(state) || 99,
                          limitMs: 100,
                        },
                      },
              })),
      },
    ],
  });
  for (const a of states) {
    for (const b of states) {
      for (const c of states) {
        const sequence = [a, b, c];
        const result = recurringLimitUse([
          ...sequence.map((state, i) => ({
            run: String(i + 1),
            reports: [report(state), report(i === 0 ? "46" : "absent", "another test")],
          })),
          { run: "4", reports: [report("46")] },
        ]);
        const high = sequence.flatMap((state, i) =>
          state === "46" || state === "repeat"
            ? [{ run: String(i + 1), usedMs: state === "repeat" ? 48 : 46, limitMs: 100 }]
            : [],
        );
        expect(result, sequence.join(", ")).toEqual(
          high.length < 2 ? [] : [{ file, test: "a timed test", readings: high }],
        );
      }
    }
  }
  expect(
    recurringLimitUse([
      { run: "1", reports: [report("46")] },
      { run: "2", reports: [report("46", undefined, "tests/focused-rounds.test.ts")] },
    ]),
  ).toEqual([]);
});

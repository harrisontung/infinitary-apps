import type { ComputerAnswer } from "@shared/computerUse";
import { expect, it } from "vitest";
import { channelFixture, shell } from "../../../tests/helpers/axiChannelFixture";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { computerCommands, computerOutput } from "./computerCommands";

const fixture = channelFixture(bundleAxiProcess);
const { openChannel } = fixture;

async function asked(
  name: string,
  positional: string[],
  flags: Record<string, string | boolean> = {},
): Promise<[string, unknown]> {
  let sent: [string, unknown] | undefined;
  await computerCommands()[name]?.run(
    { positional, flags },
    {
      call: async (_command, op, input) => {
        sent = [op, input];
        return { kind: "answer", answer: { text: "done" } };
      },
    },
  );
  if (!sent) throw new Error("nothing was asked");
  return sent;
}

const act = (input: Record<string, unknown>) => ["computer.act", input];

it("has the plan's verbs, and none that reads the clipboard or the whole screen", () => {
  expect(Object.keys(computerCommands())).toEqual([
    ...["apps", "open", "windows", "snapshot", "screenshot", "click", "hover", "drag", "scroll"],
    ...["fill", "type", "press", "menu", "wait", "front", "close", "stop"],
  ]);
});

it("turns arguments into the owner's operations", async () => {
  expect(await asked("open", ["Font", "Book"], { "--reason": "look" })).toEqual([
    "computer.open",
    { app: "Font Book", reason: "look" },
  ]);
  expect(await asked("click", ["@g1:e5"], { "--right": true })).toEqual(
    act({ verb: "click", ref: "@g1:e5", button: "right" }),
  );
  expect(await asked("click", ["12,8"], { "--window": "4" })).toEqual(
    act({ verb: "click", at: { x: 12, y: 8 }, window: 4 }),
  );
  expect(await asked("drag", ["1,2", "3,4"])).toEqual(
    act({ verb: "drag", at: { x: 1, y: 2 }, to: { x: 3, y: 4 } }),
  );
  expect(await asked("fill", ["@g1:e2", "two words"])).toEqual(
    act({ verb: "fill", ref: "@g1:e2", text: "two words" }),
  );
  expect(await asked("menu", ["File", "Save As…"])).toEqual(
    act({ verb: "menu", path: ["File", "Save As…"] }),
  );
});

it.each([
  ["open", ["Notes"], {}],
  ["screenshot", [], {}],
  ["front", [], {}],
  ["click", ["Save"], {}],
  ["hover", ["@g1:e1"], {}],
  ["drag", ["1,2"], {}],
  ["scroll", ["sideways"], {}],
  ["wait", ["31"], {}],
  ["snapshot", [], { "--window": "first" }],
])("refuses %s %j %j with how it is written", async (name, positional, flags) => {
  await expect(asked(name, positional, flags)).rejects.toMatchObject({
    code: "VALIDATION_ERROR",
    suggestions: [expect.stringContaining(`infinitary-computer-axi ${name}`)],
  });
});

it.each([
  ["refused", "REFUSED"],
  ["locked", "POLICY_LOCKED"],
  ["unknown", "OUTCOME_UNKNOWN"],
] as const)("fails with a code of its own when the owner says %s", (refused, code) => {
  expect(() =>
    computerOutput("click", { kind: "answer", answer: { refused, text: "No." } }),
  ).toThrow(expect.objectContaining({ code }));
});

it("is in a task's shell only when the task was given it", async () => {
  const channel = await openChannel();
  const calls: unknown[] = [];
  const computer = {
    run: async (op: string, input: unknown): Promise<ComputerAnswer> => {
      calls.push([op, input]);
      return { data: { window: 1 }, outline: '[g1:e1] button "Save"' };
    },
  };
  const granted = channel.grant("task-a", { computer });
  const read = await shell(granted, ["snapshot"], {}, "infinitary-computer-axi");
  expect(read).toMatchObject({ exitCode: 0 });
  expect(read.stdout).toContain('[g1:e1] button "Save"');
  expect(calls).toEqual([["computer.snapshot", {}]]);

  const without = channel.grant("task-b", { computer: undefined, feedback: undefined } as never);
  const refused = await shell(without, ["snapshot"], {}, "infinitary-computer-axi");
  expect(refused.exitCode).not.toBe(0);
  expect(calls).toHaveLength(1);
});

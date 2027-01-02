import { expect, it, vi } from "vitest";
import { crewmateToolDelegate } from "../../../tests/helpers/crewmateToolDelegate";
import { firstmateTools } from "../../../tests/helpers/firstmateTools";
import { bashQuote } from "../../../tests/helpers/generatedCalls";
import { seatCommandsNote, seatCommandTool, seatToolSpec } from "../axi/seatCommands";
import { CREWMATE_TOOLS } from "../pi/crewmateTaskTools";
import { piToolOf } from "../pi/toolSpec";
import { commandSchema, type JsonSchema, validateToolArgs } from "./toolArgs";
import { type BoundTool, bindTools } from "./tools";

// Intent: a trim serves some nested shapes open so the schema stops repeating what a field's words
// or a guide already spell. The rule: a call to such a tool is accepted or refused, and reaches the
// tool, exactly as it would with the whole shape served, and its command's template and help still
// draw that shape. Every one-place change of each opened field is tried, on every way a call comes in.

vi.setConfig({ testTimeout: 60_000 });

const ODD: readonly unknown[] = [null, true, 1, -1, "", "1", "stray", [], ["stray"], {}, [{}]];
const STRAY = "misplaced_field";

/** One value the shape takes, with every field it lists. */
function sample(schema: JsonSchema): unknown {
  const members = schema.anyOf ?? schema.oneOf;
  if (members) return sample(members[0] as JsonSchema);
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  if (schema.type === "array") return [schema.items ? sample(schema.items) : "x"];
  if (schema.type === "object")
    return Object.fromEntries(
      Object.entries(schema.properties ?? {}).map(([name, field]) => [name, sample(field)]),
    );
  if (schema.type === "boolean") return true;
  if (schema.type === "integer" || schema.type === "number") return schema.minimum ?? 1;
  return "x".repeat(Math.max(1, schema.minLength ?? 1));
}

/** The sample, and it with each single place left out, given each odd value, or given a stray field. */
function oneChange(schema: JsonSchema): unknown[] {
  const members = schema.anyOf ?? schema.oneOf;
  if (members) return [...members.flatMap(oneChange), ...ODD];
  const whole = sample(schema);
  const inside: unknown[] = [];
  if (schema.type === "array" && schema.items)
    inside.push(...oneChange(schema.items).map((item) => [item]), [whole, whole].flat());
  if (schema.type === "object" && schema.properties) {
    const fields = whole as Record<string, unknown>;
    inside.push({ ...fields, [STRAY]: "kept?" });
    for (const [name, field] of Object.entries(schema.properties)) {
      const { [name]: _left, ...rest } = fields;
      inside.push(rest, ...oneChange(field).map((value) => ({ ...rest, [name]: value })));
    }
  }
  return [whole, ...inside, ...ODD];
}

/** What a call comes to: the arguments the tool hears, or the words it is refused with. */
async function outcome(call: () => unknown): Promise<unknown> {
  try {
    return await call();
  } catch (error) {
    return { refused: (error as Error).message };
  }
}

/** The tool as it would be with its whole shapes served. */
function servedWhole({ wholeFields: _, ...tool }: BoundTool): BoundTool {
  return { ...tool, parameters: commandSchema({ ...tool, wholeFields: _ }) as never };
}

type Call = (args: Record<string, unknown>) => unknown;

/** Each way a call comes in to one form of a tool, hearing the call in place of doing its work. */
function waysInto(tool: BoundTool, verb: string | undefined): Record<string, Call> {
  const pi = piToolOf(tool);
  let heard: unknown;
  const run = async (params: unknown) => {
    heard = params;
    return { text: "heard" };
  };
  const command = seatCommandTool([{ ...tool, run }]);
  return {
    "the app's check": (args) => validateToolArgs(tool, args),
    "Pi's check": (args) => pi.prepareArguments?.(structuredClone(args)),
    ...(verb && {
      "its command": async (args: Record<string, unknown>) => {
        heard = undefined;
        await command.run({ command: `${verb} --input ${bashQuote(JSON.stringify(args))}` });
        return { heard };
      },
    }),
  };
}

async function opened() {
  const held = {
    firstmate: await firstmateTools(),
    crewmate: bindTools(CREWMATE_TOOLS, crewmateToolDelegate()),
  };
  return Object.entries(held).flatMap(([seat, tools]) =>
    tools.filter((tool) => tool.wholeFields).map((tool) => ({ seat, tool, tools })),
  );
}

it("takes and refuses the same calls with a shape served open as with it served whole", async () => {
  const different: string[] = [];
  const oneSided: string[] = [];
  let tried = 0;
  for (const { seat, tool } of await opened()) {
    const verb =
      seat === "firstmate"
        ? seatCommandsNote([tool]).match(/`(infinitary-\S+ \S+)/)?.[1]
        : undefined;
    const open = waysInto(tool, verb);
    const whole = waysInto(servedWhole(tool), verb);
    const needed = Object.entries(sample(commandSchema(tool)) as Record<string, unknown>).filter(
      ([name]) => tool.parameters.required?.includes(name),
    );
    for (const [name, field] of Object.entries(tool.wholeFields ?? {})) {
      const answers = new Set<boolean>();
      for (const value of oneChange(field as JsonSchema)) {
        const args = { ...Object.fromEntries(needed), [name]: value };
        answers.add(validateToolArgs(tool, args).ok);
        for (const [way, call] of Object.entries(open)) {
          const now = JSON.stringify(await outcome(() => call(args)));
          const before = JSON.stringify(await outcome(() => whole[way]?.(args)));
          if (now !== before)
            different.push(`${way}: ${seat} ${tool.name}.${name} ${JSON.stringify(value)}`);
          tried += 1;
        }
      }
      if (answers.size < 2) oneSided.push(`${seat} ${tool.name}.${name}`);
    }
  }
  expect(different).toEqual([]);
  expect(oneSided, "a field whose cases are all accepted or all refused").toEqual([]);
  expect(tried).toBeGreaterThan(1_000);
});

it("draws the whole shape in a command's template and help, which the served schema leaves out", async () => {
  const fields = await opened();
  expect(fields.map(({ tool }) => tool.name)).toContain("emit_card");
  for (const { tool, tools } of fields) {
    const held = new Map(tools.map((each) => [each.name, each]));
    const spec = seatToolSpec(tool, held);
    expect(spec).toEqual(seatToolSpec(servedWhole(tool), held));
    expect(JSON.stringify(tool.parameters).length).toBeLessThan(
      JSON.stringify(spec.parameters).length,
    );
  }
});

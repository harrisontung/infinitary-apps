import {
  COMPUTER_COMMAND,
  COMPUTER_WAIT_MAX_SECONDS,
  type ComputerAnswer,
  type ComputerOp,
  type ComputerOpInput,
  type PicturePoint,
  SCROLL_DIRECTIONS,
} from "@shared/computerUse";
import { encode } from "@toon-format/toon";
import { AxiError } from "axi-sdk-js";
import type { AxiArguments, AxiCommand, TaskAxiCli } from "./cli";
import type { ChannelReply } from "./protocol";

/**
 * `infinitary-computer-axi`, the computer command
 * (docs/axi-commands/computer-command.md; docs/computer-use.md): a crewmate sees and uses one app
 * on the computer its task runs on. The table only turns arguments into the
 * owner's operations and prints their answers; every rule stays the owner's,
 * reached through the task's channel. Nothing here reads the clipboard or
 * the whole screen.
 */
export type ComputerReply = ChannelReply<ComputerAnswer>;

export type ComputerConnection = {
  call: <Op extends ComputerOp>(
    command: string,
    op: Op,
    input: ComputerOpInput[Op],
  ) => Promise<ComputerReply>;
};

const DESCRIPTION =
  "One app on the computer this task runs on: open an app the person allowed, read its windows as outlines with refs, use it behind the person's own windows, and picture its window into your evidence folder. Never the clipboard, the whole screen, macOS's own questions or Infinitary.";

const LAST_STEP =
  "Passwords, and the last step of a purchase, a send or a deletion, stay the person's: ask on a card";

function invalid(message: string, spec: string): never {
  throw new AxiError(message, "VALIDATION_ERROR", [`Usage: ${COMPUTER_COMMAND} ${spec}`]);
}

const CODES = {
  refused: "REFUSED",
  invalid: "VALIDATION_ERROR",
  locked: "POLICY_LOCKED",
  unknown: "OUTCOME_UNKNOWN",
} as const;

function answerOutput(answer: ComputerAnswer, lead = ""): string {
  if (answer.refused)
    throw new AxiError(
      `${lead}${answer.text ?? "Refused."}`,
      CODES[answer.refused],
      answer.next ?? [],
    );
  const parts: string[] = [];
  const facts = { ...(answer.text ? { computer: answer.text } : {}), ...answer.data };
  if (Object.keys(facts).length > 0) parts.push(encode(facts));
  if (answer.outline !== undefined) parts.push(answer.outline || "(nothing to show)");
  if (answer.next?.length) parts.push(encode({ help: answer.next }));
  return `${parts.join("\n")}\n`;
}

export function computerOutput(command: string, reply: ComputerReply): string {
  switch (reply.kind) {
    case "answer":
      return answerOutput(reply.answer);
    case "running":
      return `${encode({
        running: command,
        note: `It goes on past this shell's time limit; its answer is kept for your next \`${COMPUTER_COMMAND}\` command.`,
        help: [
          `Run \`${COMPUTER_COMMAND}\` to read its answer once it finishes`,
          `Never run ${command} again for it: that would do it twice`,
        ],
      })}\n`;
    case "earlier": {
      const lead = `Your earlier ${reply.command} finished, so this ${command} was not run; run it again if you still need it`;
      if (reply.answer.refused) return answerOutput(reply.answer, `${lead}: `);
      return `${encode({ earlier: lead })}\n${answerOutput(reply.answer)}`;
    }
    case "busy":
      throw new AxiError(
        `Your earlier ${reply.command} is still running, so this command was not run`,
        "BUSY",
        [
          `Run \`${COMPUTER_COMMAND}\` to read its answer once it finishes`,
          `\`${COMPUTER_COMMAND} stop\` ends it now`,
        ],
      );
  }
}

function text(args: AxiArguments, flag: string): string | undefined {
  const value = args.flags[flag];
  return typeof value === "string" && value.trim() ? value : undefined;
}

function whole(args: AxiArguments, flag: string, spec: string): number | undefined {
  const value = args.flags[flag];
  if (value === undefined) return undefined;
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : 0;
  if (!Number.isSafeInteger(number) || number < 1)
    invalid(`${flag} needs a whole number from 1`, spec);
  return number;
}

function windowOf(args: AxiArguments, spec: string): { window?: number } {
  const window = whole(args, "--window", spec);
  return window === undefined ? {} : { window };
}

function reasonOf(args: AxiArguments, spec: string): string {
  return text(args, "--reason") ?? invalid("Say why with --reason", spec);
}

function point(value: string | undefined): PicturePoint | undefined {
  const match = /^(\d+),(\d+)$/.exec(value?.trim() ?? "");
  return match ? { x: Number(match[1]), y: Number(match[2]) } : undefined;
}

function none(args: AxiArguments, spec: string): void {
  if (args.positional.length > 0) invalid(`${spec} takes no arguments`, spec);
}

/** A control or a place to act on: a ref from the latest outline, or `x,y` in the latest picture. */
function placeOf(value: string, spec: string): { ref: string } | { at: PicturePoint } {
  const at = point(value);
  if (at) return { at };
  if (!/^@?\[?g\d+:e\d+\]?$/i.test(value.trim()))
    invalid(
      `${JSON.stringify(value)} is neither a ref, such as @g1:e5, nor a point, such as 120,80`,
      spec,
    );
  return { ref: value.trim() };
}

function command(
  usage: string,
  description: string,
  run: (args: AxiArguments, computer: ComputerConnection, spec: string) => Promise<string>,
  flags?: AxiCommand<ComputerConnection>["flags"],
): AxiCommand<ComputerConnection> {
  return {
    usage,
    description,
    ...(flags ? { flags } : {}),
    run: (args, connection) => run(args, connection, usage),
  };
}

async function ask<Op extends ComputerOp>(
  computer: ComputerConnection,
  name: string,
  op: Op,
  input: ComputerOpInput[Op],
): Promise<string> {
  return computerOutput(name, await computer.call(name, op, input));
}

const WINDOW = { "--window": "value" } as const;

// i18n-exempt: a command's words, read in the crewmate's shell, in English
export function computerCommands(): Record<string, AxiCommand<ComputerConnection>> {
  return {
    apps: command(
      "apps",
      "List this computer's apps, with whether the person allows each for this task.",
      async (args, computer, spec) => {
        none(args, spec);
        return ask(computer, "apps", "computer.apps", {});
      },
    ),
    open: command(
      "open <app> --reason '<why>'",
      "Open one app by its name or id, behind the person's own windows, and hold it for this task. One task uses one app at a time, and only one the person allowed.",
      async (args, computer, spec) => {
        const app = args.positional.join(" ").trim();
        if (!app) invalid("open needs the app's name or id", spec);
        return ask(computer, "open", "computer.open", { app, reason: reasonOf(args, spec) });
      },
      { "--reason": "value" },
    ),
    windows: command(
      "windows",
      "List the open app's windows with their numbers, for --window.",
      async (args, computer, spec) => {
        none(args, spec);
        return ask(computer, "windows", "computer.windows", {});
      },
    ),
    snapshot: command(
      "snapshot [--find '<words>'] [--window <n>]",
      "Read a window as an outline whose controls have refs, such as [g1:e5]. A new outline ends the refs of the window's earlier one. --find shows the lines around some words.",
      async (args, computer, spec) => {
        none(args, spec);
        const find = text(args, "--find");
        return ask(computer, "snapshot", "computer.snapshot", {
          ...windowOf(args, spec),
          ...(find ? { find } : {}),
        });
      },
      { "--find": "value", ...WINDOW },
    ),
    screenshot: command(
      "screenshot --reason '<why>' [--window <n>]",
      "Picture one window of the app into your evidence folder: only when the outline does not show what you need, since a window can hold the person's own details.",
      async (args, computer, spec) => {
        none(args, spec);
        return ask(computer, "screenshot", "computer.screenshot", {
          reason: reasonOf(args, spec),
          ...windowOf(args, spec),
        });
      },
      { "--reason": "value", ...WINDOW },
    ),
    click: command(
      "click <@ref | x,y> [--double | --right] [--window <n>]",
      `Click a control by its ref, or a point in the window's latest picture. ${LAST_STEP}.`,
      async (args, computer, spec) => {
        const [place, extra] = args.positional;
        if (!place || extra !== undefined) invalid("click needs one ref or point", spec);
        if (args.flags["--double"] === true && args.flags["--right"] === true)
          invalid("click takes --double or --right, not both", spec);
        return ask(computer, "click", "computer.act", {
          verb: "click",
          ...placeOf(place, spec),
          ...(args.flags["--double"] === true ? { double: true } : {}),
          ...(args.flags["--right"] === true ? { button: "right" as const } : {}),
          ...windowOf(args, spec),
        });
      },
      { "--double": "switch", "--right": "switch", ...WINDOW },
    ),
    hover: command(
      "hover <x,y> [--window <n>]",
      "Rest on a point in the window's latest picture without pressing, for what only shows then.",
      async (args, computer, spec) => {
        const at = point(args.positional[0]);
        if (!at || args.positional.length > 1)
          invalid("hover needs one point, such as 120,80", spec);
        return ask(computer, "hover", "computer.act", {
          verb: "hover",
          at,
          ...windowOf(args, spec),
        });
      },
      WINDOW,
    ),
    drag: command(
      "drag <x,y> <x,y> [--window <n>]",
      "Drag from one point to another in the window's latest picture.",
      async (args, computer, spec) => {
        const [from, to, extra] = args.positional;
        const at = point(from);
        const end = point(to);
        if (!at || !end || extra !== undefined)
          invalid("drag needs two points, such as 120,80 300,80", spec);
        return ask(computer, "drag", "computer.act", {
          verb: "drag",
          at,
          to: end,
          ...windowOf(args, spec),
        });
      },
      WINDOW,
    ),
    scroll: command(
      "scroll <up|down|left|right> [<@ref | x,y>] [--amount <n>] [--window <n>]",
      "Scroll the window, or the part under a ref or a point.",
      async (args, computer, spec) => {
        const [asked, place, extra] = args.positional;
        const direction = SCROLL_DIRECTIONS.find((each) => each === asked);
        if (!direction || extra !== undefined)
          invalid(`scroll needs one of ${SCROLL_DIRECTIONS.join(", ")}`, spec);
        const amount = whole(args, "--amount", spec);
        if (amount !== undefined && amount > 50) invalid("--amount takes 50 at most", spec);
        return ask(computer, "scroll", "computer.act", {
          verb: "scroll",
          direction,
          ...(place ? placeOf(place, spec) : {}),
          ...(amount ? { amount } : {}),
          ...windowOf(args, spec),
        });
      },
      { "--amount": "value", ...WINDOW },
    ),
    fill: command(
      "fill <@ref> '<text>'",
      `Replace a field's value, or choose an option of a menu button by its name. ${LAST_STEP}.`,
      async (args, computer, spec) => {
        const [ref, ...words] = args.positional;
        if (!ref || words.length === 0) invalid("fill needs a ref and the text", spec);
        const place = placeOf(ref, spec);
        if (!("ref" in place)) invalid("fill needs a ref, not a point", spec);
        return ask(computer, "fill", "computer.act", {
          verb: "fill",
          ref: place.ref,
          text: words.join(" "),
        });
      },
    ),
    type: command(
      "type '<text>' [--into <@ref>] [--window <n>]",
      `Type at the cursor, or into a field. ${LAST_STEP}.`,
      async (args, computer, spec) => {
        const words = args.positional.join(" ");
        if (!words) invalid("type needs the text", spec);
        const into = text(args, "--into");
        const place = into ? placeOf(into, spec) : undefined;
        if (place && !("ref" in place)) invalid("--into needs a ref, not a point", spec);
        return ask(computer, "type", "computer.act", {
          verb: "type",
          text: words,
          ...(place && "ref" in place ? { ref: place.ref } : {}),
          ...windowOf(args, spec),
        });
      },
      { "--into": "value", ...WINDOW },
    ),
    press: command(
      "press <keys> [<@ref>] [--window <n>]",
      "Press a key or a shortcut of the app's, such as return or cmd+s. One that pastes, pictures the screen or belongs to macOS is refused.",
      async (args, computer, spec) => {
        const [keys, ref, extra] = args.positional;
        if (!keys || extra !== undefined) invalid("press needs one key or shortcut", spec);
        const place = ref ? placeOf(ref, spec) : undefined;
        if (place && !("ref" in place)) invalid("press takes a ref, not a point", spec);
        return ask(computer, "press", "computer.act", {
          verb: "press",
          keys,
          ...(place && "ref" in place ? { ref: place.ref } : {}),
          ...windowOf(args, spec),
        });
      },
      WINDOW,
    ),
    menu: command(
      "menu '<menu>' '<item>' ... [--window <n>]",
      "Choose an item of the app's own menus by the names on the way to it, such as menu File 'Save As…'.",
      async (args, computer, spec) => {
        if (args.positional.length < 2) invalid("menu needs a menu and an item", spec);
        return ask(computer, "menu", "computer.act", {
          verb: "menu",
          path: [...args.positional],
          ...windowOf(args, spec),
        });
      },
      WINDOW,
    ),
    wait: command(
      "wait <seconds> [--text '<words>'] [--window <n>]",
      `Wait up to ${COMPUTER_WAIT_MAX_SECONDS} seconds, or only until the window shows some words.`,
      async (args, computer, spec) => {
        const [asked, extra] = args.positional;
        const seconds = asked && /^\d+$/.test(asked) ? Number(asked) : 0;
        if (extra !== undefined || seconds < 1 || seconds > COMPUTER_WAIT_MAX_SECONDS)
          invalid(`wait needs seconds, from 1 to ${COMPUTER_WAIT_MAX_SECONDS}`, spec);
        const words = text(args, "--text");
        return ask(computer, "wait", "computer.wait", {
          seconds,
          ...(words ? { text: words } : {}),
          ...windowOf(args, spec),
        });
      },
      { "--text": "value", ...WINDOW },
    ),
    front: command(
      "front --reason '<why>' [--window <n>]",
      "Bring the window in front of the person's and take the pointer and keyboard, only when the app refuses an action behind other windows. One task has them at a time, until it closes the app or is idle for a minute.",
      async (args, computer, spec) => {
        none(args, spec);
        return ask(computer, "front", "computer.front", {
          reason: reasonOf(args, spec),
          ...windowOf(args, spec),
        });
      },
      { "--reason": "value", ...WINDOW },
    ),
    close: command(
      "close",
      "Let the app go once what runs is done. The app itself stays open.",
      async (args, computer, spec) => {
        none(args, spec);
        return ask(computer, "close", "computer.close", {});
      },
    ),
    stop: command(
      "stop",
      "End computer use at once, even while an action runs; its answer says when that action's outcome is unknown.",
      async (args, computer, spec) => {
        none(args, spec);
        return ask(computer, "stop", "computer.stop", {});
      },
    ),
  };
}

export function computerAxi(
  version: string,
  connect: () => Promise<ComputerConnection>,
): TaskAxiCli<ComputerConnection> {
  return {
    name: COMPUTER_COMMAND,
    description: DESCRIPTION,
    version,
    connect,
    // i18n-exempt: served to the crew in English
    bare: "the app this task has open, and the answer of an earlier command",
    home: async (computer) => ask(computer, "status", "computer.status", {}),
    commands: computerCommands(),
  };
}

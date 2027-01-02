import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { runInTerminal } from "./opener";

// INF-19812's rules (docs/required-actions.md, "Opening it"):
//
// 1. A terminal is said to have opened only after the step's own script
//    started in it, whatever the program that opens terminals answered.
// 2. A run given up as not opened never runs its command, however late its
//    window starts; and a run that was not given up is heard to its end.
//
// This bounded check runs every case on the real opener and the real wrapper
// under /bin/sh: the opening program succeeds, fails or keeps running; the
// window starts at once, just as the app gives up, after it gave up or never;
// and the person presses Return, or closes the window. Every window starts the
// script at the path the opener was given, and one that is late says so.

const ANSWERS = ["says it opened", "fails", "keeps running"] as const;
const STARTS = ["at once", "as the app gives up", "after the app gave up", "never"] as const;
const PERSONS = ["presses Return", "closes the window"] as const;
type Case = {
  answer: (typeof ANSWERS)[number];
  start: (typeof STARTS)[number];
  person: (typeof PERSONS)[number];
};
const CASES: Case[] = ANSWERS.flatMap((answer) =>
  STARTS.flatMap((start) => PERSONS.map((person) => ({ answer, start, person }))),
);
/** Long enough for a busy computer to start a script that starts at once; the "as the app gives up" case lands on it. */
const OPEN_WAIT_MS = 1_500;
/** Starts that land around the moment the app gives up, on both sides of it. */
const AROUND = [-60, -20, -5, 0, 5, 20, 60];

afterEach(() => vi.unstubAllEnvs());

async function played({ answer, start, person }: Case, around = 0) {
  const root = scratchDir("infinitary-step-opened-");
  // A run that was given up leaves its folder, here inside this case's own.
  vi.stubEnv("TMPDIR", root);
  const at = (name: string) => join(root, name);
  writeFileSync(at("typed"), person === "presses Return" ? "\n" : "");
  const window = `SHELL=/bin/sh /bin/sh "$1" < '${at("typed")}' > '${at("printed")}' 2>&1; : > '${at("closed")}'`;
  const inTime = `dir=$(dirname "$1"); while [ -d "$dir" ] && [ ! -f "$dir/pid" ]; do sleep 0.02; done`;
  const starts = {
    "at once": `( ${window} ) & ${inTime}`,
    "as the app gives up": `( sleep ${((OPEN_WAIT_MS + around) / 1000).toFixed(3)}; ${window} ) &`,
    "after the app gave up": `( while [ ! -f '${at("over")}' ]; do sleep 0.02; done; ${window} ) &`,
    never: "",
  }[start];
  const answers = {
    "says it opened": "exit 0",
    fails: "exit 1",
    "keeps running": "sleep 2.2; exit 0",
  }[answer];
  writeFileSync(at("open"), `#!/bin/sh\n${starts}\n${answers}\n`, {
    mode: 0o700,
  });
  const order: string[] = [];
  const result = await runInTerminal(
    {
      runId: "run-1",
      task: "task-1",
      generation: 1,
      title: "Rebuild",
      command: `: > '${at("ran")}'`,
    },
    {
      platform: process.platform,
      standIn: at("open"),
      pollMs: 20,
      openWaitMs: OPEN_WAIT_MS,
      opened: () => order.push("opened"),
    },
  );
  writeFileSync(at("over"), "");
  // Every window this case opens has closed before the command's mark is read.
  if (start !== "never")
    await expect.poll(() => existsSync(at("closed")), { timeout: 10_000, interval: 20 }).toBe(true);
  const printed = start === "never" ? "" : readFileSync(at("printed"), "utf8");
  return { result, opened: order.length, ran: existsSync(at("ran")), printed };
}

describe.skipIf(process.platform === "win32")("a step's terminal opened or given up", () => {
  it.each(CASES)(
    "bounded: the opener $answer, the window starts $start, the person $person",
    { timeout: 30_000 },
    async (which) => {
      const { result, opened, ran, printed } = await played(which);
      const gaveUp = result.status === "no-terminal";
      expect(opened).toBe(gaveUp ? 0 : 1);
      if (gaveUp) expect(ran).toBe(false);
      else
        expect(result).toEqual(
          which.person === "presses Return"
            ? { status: "ran", exit: 0, output: "" }
            : { status: "not-run", reason: "closed" },
        );
      expect(ran).toBe(result.status === "ran");
      expect(printed.includes(m.terminalStepLate())).toBe(gaveUp && which.start !== "never");
      if (which.start === "at once") expect(gaveUp).toBe(false);
      if (which.start === "after the app gave up" || which.start === "never")
        expect(gaveUp).toBe(true);
    },
  );

  it("bounded: exactly one of a late window and the app that gave up wins, on both sides of the moment", {
    timeout: 60_000,
  }, async () => {
    for (const around of AROUND) {
      const { result, opened, ran, printed } = await played(
        { answer: "says it opened", start: "as the app gives up", person: "presses Return" },
        around,
      );
      expect({ around, opened, ran, late: printed.includes(m.terminalStepLate()) }).toEqual({
        around,
        late: result.status !== "ran",
        opened: result.status === "ran" ? 1 : 0,
        ran: result.status === "ran",
      });
    }
  });
});

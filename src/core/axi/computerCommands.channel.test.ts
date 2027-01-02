import { join } from "node:path";
import type { ComputerAnswer } from "@shared/computerUse";
import { expect, it, vi } from "vitest";
import { BIN_DIR, channelFixture, shell } from "../../../tests/helpers/axiChannelFixture";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { deferred } from "../../../tests/helpers/deferred";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { forkChildProcess } from "../sql/forkChildProcess";
import { AxiChannel } from "./channel";

const fixture = channelFixture(bundleAxiProcess);

async function openChannel() {
  let off = false;
  const channel = await AxiChannel.open({
    spawner: forkChildProcess(fixture.entry),
    binDir: BIN_DIR,
    version: "9.9.9-test",
    keysDir: join(scratchDir("infinitary-axi-computer-"), "task-channel"),
    computerUseDisabled: () => off,
  });
  fixture.channels.push(channel);
  const policy = (on: boolean) => {
    off = on;
  };
  return { channel, policy };
}

/** A command that outlasted its minute, whose answer then came with no one left to read it. */
async function putBy(args: string[], answer: ComputerAnswer) {
  const { channel, policy } = await openChannel();
  const [asked, held] = [deferred<void>(), deferred<ComputerAnswer>()];
  const ran: string[] = [];
  const granted = channel.grant("task-a", {
    computer: {
      run: async (op: string): Promise<ComputerAnswer> => {
        ran.push(op);
        if (ran.length > 1) return { text: `ran ${op}` };
        asked.resolve();
        return held.promise;
      },
    },
  });
  const run = (...words: string[]) => shell(granted, words, {}, "infinitary-computer-axi");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const slow = run(...args);
  await asked.promise;
  vi.advanceTimersToNextTimer();
  expect((await slow).stdout).toContain("running");
  vi.useRealTimers();
  held.resolve(answer);
  return { run, ran, policy };
}

it("reads back an action that finished before a stop, so its unknown outcome is told", async () => {
  const unknown = { text: "It may have happened.", refused: "unknown" } as const;
  const { run, ran } = await putBy(["press", "return"], unknown);
  expect((await run("stop")).stdout).toContain("OUTCOME_UNKNOWN");
  expect(ran).toEqual(["computer.act"]);
  expect((await run("stop")).stdout).toContain("ran computer.stop");
});

it("names the policy to a task without the command, which otherwise hears it has none", async () => {
  const { channel, policy } = await openChannel();
  const granted = channel.grant("task-b", {});
  const run = () => shell(granted, ["apps"], {}, "infinitary-computer-axi");
  expect((await run()).stdout).toContain("code: NO_TOOL");
  policy(true);
  const refused = await run();
  expect(refused.stdout).toContain("code: POLICY_LOCKED");
  expect(refused.stdout).toContain("disableComputerUse");
});

it("names the policy to a task with the command, and hands out nothing read before it", async () => {
  const read = { outline: "the words in the window" };
  const { run, ran, policy } = await putBy(["snapshot"], read);
  policy(true);
  const refused = await run("windows");
  expect(refused.stdout).toContain("code: POLICY_LOCKED");
  expect(refused.stdout).toContain("disableComputerUse");
  policy(false);
  expect((await run("windows")).stdout).toContain("ran computer.windows");
  expect(ran).toEqual(["computer.snapshot", "computer.windows"]);
});

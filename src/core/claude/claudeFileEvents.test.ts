import { afterEach, expect, it, vi } from "vitest";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  scriptedClaudeFactory,
  scriptedClaudeQuery,
  scriptedRecordsFlushed,
} from "../../../tests/helpers/scriptedClaudeQuery";
import { fseventsdSampler } from "../placed/fseventsdReading";

afterEach(scriptedRecordsFlushed);

// The approved file change service plan reopens Infinitary's Claude connection at the next turn.
it("finishes the current Claude turn before replacing its attachment after fseventsd restarts", async () => {
  const first = {
    pid: 4487,
    started: Date.parse("2026-11-23T20:00:00Z"),
    footprintBytes: 75 * 1024 ** 3,
    compressedBytes: 63 * 1024 ** 3,
    cpuPercent: 51,
  };
  await fseventsdSampler(async () => first)();
  const replacement = {
    pid: 3385,
    started: Date.parse("2026-12-01T18:11:29Z"),
    footprintBytes: 3_538_944,
    compressedBytes: 0,
    cpuPercent: 11,
  };
  let inputReceived: () => void = () => {};
  const active = new Promise<void>((resolve) => {
    inputReceived = resolve;
  });
  function finish(emit: (message: unknown) => void) {
    emit({ type: "result", subtype: "success", is_error: false, result: "Done." });
    emit({ type: "system", subtype: "session_state_changed", state: "idle" });
  }
  const claude = scriptedClaudeQuery({
    onInput: (message, emit) => {
      emit({ type: "system", subtype: "session_state_changed", state: "running" });
      emit({ type: "user", isReplay: true, uuid: message.uuid, message: message.message });
      if (message.message.content === "Read the project.") inputReceived();
      else finish(emit);
    },
  });
  const session = await scriptedClaudeFactory({
    configDir: scratchDir("infinitary-claude-file-events-"),
    query: claude.factory,
  }).open(codingSpec({ binding: { backend: "claude", accountId: "claude" }, cwd: "/worktree" }));
  const turn = session.prompt("Read the project.");
  try {
    await active;
    const old = claude.harness();
    await fseventsdSampler(async () => replacement)();
    expect(claude.attachments).toEqual([old]);
    expect(old.closed()).toBe(false);
    expect(old.interrupts()).toBe(0);
    finish(old.emit);
    await turn;
    await session.prompt("Keep working.");
    expect(claude.attachments).toHaveLength(2);
    expect(old.closed()).toBe(true);
    expect(claude.harness().inputs[0]?.message.content).toBe("Keep working.");
    await session.prompt("Summarize the work.");
    expect(claude.attachments).toHaveLength(2);
  } finally {
    for (const attachment of claude.attachments) attachment.end();
    await turn.catch(() => {});
    session.dispose();
    await session.closed();
  }
});

type Step = "restart" | "start" | "end" | "message";

/** A crewmate's open session, its client's background commands and the service, moved one step at a time. */
async function crewmate() {
  let pid = 131;
  const restart = () =>
    fseventsdSampler(async () => ({
      pid: ++pid,
      started: Date.parse("2027-01-01T19:56:37Z") + pid,
      footprintBytes: 3_538_944,
      compressedBytes: 0,
      cpuPercent: 11,
    }))();
  await restart();
  const stopped: string[] = [];
  const claude = scriptedClaudeQuery({
    onInput: (message, emit) => {
      emit({ type: "system", subtype: "session_state_changed", state: "running" });
      emit({ type: "user", isReplay: true, uuid: message.uuid, message: message.message });
      emit({ type: "result", subtype: "success", is_error: false, result: "Done." });
      emit({ type: "system", subtype: "session_state_changed", state: "idle" });
    },
    onStopTask: (id) => void stopped.push(id),
  });
  const session = await scriptedClaudeFactory({
    configDir: scratchDir("infinitary-claude-file-events-"),
    query: claude.factory,
  }).open(codingSpec({ binding: { backend: "claude", accountId: "claude" }, cwd: "/worktree" }));
  let count: number | undefined;
  session.subscribe((event) => {
    if (event.type === "background_work_changed") count = event.count;
  });
  const list = async (ids: string[]) => {
    claude.harness().emit({
      type: "system",
      subtype: "background_tasks_changed",
      tasks: ids.map((task_id) => ({ task_id, task_type: "local_bash" })),
    });
    await vi.waitFor(() => expect(count).toBe(ids.length), { interval: 1 });
  };
  await session.prompt("Queue the builds.");
  return {
    claude,
    restart,
    list,
    stopped,
    message: () => session.prompt("This message only keeps your conversation ready."),
    close: async () => {
      for (const attachment of claude.attachments) attachment.end();
      session.dispose();
      await session.closed();
    },
  };
}

// INF-25898: 13 crewmates lost 30 background commands to the first idle message after a restart.
it("keeps every background command when a message follows an fseventsd restart", async () => {
  const crew = await crewmate();
  await crew.list(["build", "unit", "journeys", "lint", "watch", "guard"]);
  await crew.restart();
  await crew.message();
  expect(crew.stopped).toEqual([]);
  expect(crew.claude.attachments).toHaveLength(1);
  await crew.close();
});

it("replaces the attachment at the first message after its background commands end", async () => {
  const crew = await crewmate();
  await crew.list(["build"]);
  await crew.restart();
  await crew.message();
  await crew.list([]);
  expect(crew.claude.attachments).toHaveLength(1);
  await crew.message();
  expect(crew.claude.attachments).toHaveLength(2);
  expect(crew.stopped).toEqual([]);
  await crew.close();
});

// docs/claude-client.md, "A policy that turns bypass off": the next prompt's client asks for the allowed mode.
it("still replaces the attachment at the next message once a policy turned bypass off, background commands or not", async () => {
  const crew = await crewmate();
  const old = crew.claude.harness();
  const setPermissionMode = vi.fn(async () => {});
  Object.assign(old.query, { setPermissionMode });
  await crew.list(["build"]);
  old.emit({ type: "system", subtype: "init", permissionMode: "default" });
  await vi.waitFor(() => expect(setPermissionMode).toHaveBeenCalledWith("auto"));
  await crew.message();
  expect(crew.stopped).toEqual(["build"]);
  expect(crew.claude.attachments).toHaveLength(2);
  expect(crew.claude.harness().options.permissionMode).toBe("auto");
  await crew.close();
});

/**
 * Bounded check of INF-25898's rule: after the service restarts, a message
 * replaces a crewmate's client only when none of its background work runs,
 * and the first such message does. Every order of four steps, each a restart,
 * a command starting, the oldest one ending or a message, then a message.
 */
it("replaces an attachment after a restart exactly when a message finds no background work, in every order of four steps", async () => {
  const steps: Step[] = ["restart", "start", "end", "message"];
  const orders = Array.from({ length: steps.length ** 4 }, (_, n) => [
    ...Array.from({ length: 4 }, (_, at) => steps[Math.floor(n / steps.length ** at) % 4]),
    "message" as const,
  ]);
  for (const order of orders) {
    const crew = await crewmate();
    let running: string[] = [];
    let restarted = false;
    let clients = 1;
    for (const [at, step] of order.entries()) {
      if (step === "restart") {
        await crew.restart();
        restarted = true;
      } else if (step === "start") {
        running = [...running, `command-${at}`];
        await crew.list(running);
      } else if (step === "end") {
        running = running.slice(1);
        await crew.list(running);
      } else {
        await crew.message();
        if (restarted && running.length === 0) {
          clients += 1;
          restarted = false;
        }
      }
      expect(crew.claude.attachments.length, `${order} at ${at}`).toBe(clients);
      expect(crew.stopped, `${order} at ${at}`).toEqual([]);
    }
    await crew.close();
  }
  expect(orders).toHaveLength(256);
});

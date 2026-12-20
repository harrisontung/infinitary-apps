import { existsSync } from "node:fs";
import { PROTOCOL_VERSION } from "@shared/ipc";
import { expect, it } from "vitest";
import { openInMemoryDatabase } from "../storage/db";
import { TaskService } from "../tasks/taskService";
import { clientSetup, installClient, runClientInstaller } from "./clientSetup";

// docs/subscriptions-tab.md: an Install click may only start that client's own user installer, then check it again.
it("runs a single fixed installer only for a missing client and confirms its result", async () => {
  for (const client of ["claude", "codex"] as const)
    for (const platform of ["darwin", "linux", "win32"] as const)
      for (const state of ["present", "installed", "missing", "download failed"]) {
        const windows = platform === "win32";
        const file = windows ? "install.ps1" : "install.sh";
        const prefix = client === "claude" ? "https://claude.ai/" : "https://chatgpt.com/codex/";
        const commands: string[][] = [];
        const folders = new Set<string>();
        const run = () =>
          runClientInstaller(
            client,
            async (program, args, { cwd }) => {
              folders.add(cwd);
              commands.push([program, ...args]);
              if (state === "download failed") throw new Error("Could not download the installer");
            },
            platform,
          );
        const check = async () =>
          state === "present" || (state === "installed" && commands.length === 2)
            ? { state: "ready" }
            : { state: "missing" as const };
        const first = installClient(client, run, check);
        const second = installClient(client, run, check);
        expect(second).toBe(first);
        expect(await first).toBe(state === "present" || state === "installed");
        if (state === "present") {
          expect(commands).toEqual([]);
          continue;
        }
        expect(commands[0]?.[0]).toBe(windows ? "curl.exe" : "curl");
        expect(commands[0]?.at(-1)).toBe(prefix + file);
        expect(commands).toHaveLength(state === "download failed" ? 1 : 2);
        if (commands.length === 2) {
          expect(commands[1]?.[0]).toBe(
            windows ? "powershell.exe" : client === "claude" ? "bash" : "sh",
          );
          expect(commands[1]?.at(-1)).toBe(file);
        }
        expect(folders.size).toBe(1);
        for (const folder of folders) expect(existsSync(folder)).toBe(false);
      }
});

// docs/subscriptions-tab.md: a missing client is installed on the named computer, with a task and a fresh reading.
it("records one operation and refreshes the target group without forwarding a command", async () => {
  const db = openInMemoryDatabase();
  try {
    const tasks = new TaskService({ db, strict: true });
    const calls: unknown[][] = [];
    const setup = clientSetup({
      tasks,
      workDevices: {
        inReach: () => true,
        version: () => ({
          takesWork: true,
          contract: PROTOCOL_VERSION,
          changes: ["prompts-reach-you"],
        }),
        ask: async (...args) => {
          calls.push(args);
          return true;
        },
      },
      deviceSignIns: {
        refresh: async (id) => {
          calls.push(["read", id]);
          return true;
        },
      },
    });
    const first = setup.install("codex", "studio");
    expect(tasks.list()).toMatchObject([
      { kind: "operation", deviceId: "studio", status: "active" },
    ]);
    expect(setup.install("codex", "studio")).toBe(first);
    expect(await first).toBe(true);
    expect(tasks.list()).toMatchObject([{ kind: "operation", deviceId: "studio", status: "done" }]);
    expect(calls).toEqual([
      ["studio", "inf:sign-ins:install-client", ["codex"]],
      ["read", "studio"],
    ]);
  } finally {
    db.close();
  }
});

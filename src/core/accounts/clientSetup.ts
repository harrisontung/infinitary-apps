import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { missingClientsSchema, type SetupClient } from "@shared/clientSetup";
import * as m from "@shared/i18n/messages.generated";
import { checkClaudeClient } from "../claude/claudeCli";
import { checkCodexCli } from "../codex/codexCli";
import { contractChange, listsChange } from "../connection/contractChanges";
import type { DeviceSignIns } from "../devices/deviceSignIns";
import { hostEnv } from "../hostEnv";
import type { WorkDevices } from "../placed/workDevices";
import { hostPlatform } from "../platform";
import type { TaskService } from "../tasks/taskService";

const CLIENT_SETUP = contractChange("prompts-reach-you");
const exec = promisify(execFile);
type InstallerRun = (
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; windowsHide: boolean; timeout: number },
) => Promise<unknown>;
const vendor = { claude: "https://claude.ai/install", codex: "https://chatgpt.com/codex/install" };

export async function missingClients(): Promise<SetupClient[]> {
  const [claude, codex] = await Promise.all([checkClaudeClient(), checkCodexCli()]);
  const missing: SetupClient[] = [];
  if (claude.state === "missing") missing.push("claude");
  if (codex.state === "missing") missing.push("codex");
  return missing;
}

/** The order selects a vendor, never a URL, path or command. Fetch the entire installer before starting it. */
export async function runClientInstaller(
  client: SetupClient,
  run: InstallerRun = exec,
  platform = hostPlatform(),
): Promise<void> {
  const windows = platform === "win32";
  const file = windows ? "install.ps1" : "install.sh";
  const cwd = await mkdtemp(join(tmpdir(), "infinitary-setup-"));
  const options = { cwd, env: hostEnv(), windowsHide: true, timeout: 5 * 60_000 };
  try {
    await run(
      windows ? "curl.exe" : "curl",
      [
        "-q",
        "--fail",
        "--silent",
        "--show-error",
        "--location",
        "--proto",
        "=https",
        "--proto-redir",
        "=https",
        "--output",
        file,
        `${vendor[client]}.${windows ? "ps1" : "sh"}`,
      ],
      options,
    );
    if (windows)
      await run(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file],
        options,
      );
    else await run(client === "claude" ? "bash" : "sh", [file], options);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

const installing = new Map<SetupClient, Promise<boolean>>();
type ClientCheck = (client: SetupClient) => Promise<{ state: string }>;
export function installClient(
  client: SetupClient,
  install: (client: SetupClient) => Promise<void> = runClientInstaller,
  check: ClientCheck = async (which) =>
    which === "claude" ? checkClaudeClient() : checkCodexCli(),
): Promise<boolean> {
  const busy = installing.get(client);
  if (busy) return busy;
  const done = (async () => {
    if ((await check(client)).state === "missing") await install(client);
    return (await check(client)).state === "ready";
  })()
    .catch(() => false)
    .finally(() => installing.delete(client));
  installing.set(client, done);
  return done;
}

/** A setup operation needs no model account: the missing client may be the person's first. */
export function clientSetup(services: {
  tasks: TaskService;
  workDevices: Pick<WorkDevices, "ask" | "inReach" | "version">;
  deviceSignIns: Pick<DeviceSignIns, "refresh">;
}) {
  const { tasks, workDevices: work } = services;
  const available = (device: string) =>
    work.inReach(device) && listsChange(work.version(device)?.changes, CLIENT_SETUP);
  const running = new Map<string, Promise<boolean>>();
  return {
    missing: async (device?: string): Promise<SetupClient[]> => {
      if (!device) return missingClients();
      if (!available(device)) return [];
      return missingClientsSchema.parse(await work.ask(device, "inf:sign-ins:missing-clients", []));
    },
    install: (client: SetupClient, device?: string): Promise<boolean> => {
      if (device && !available(device)) return Promise.resolve(false);
      const key = JSON.stringify([client, device]);
      const existing = running.get(key);
      if (existing) return existing;
      const id = `client-setup-${randomUUID()}`;
      const title = client === "claude" ? m.accountsInstallClaude() : m.accountsInstallCodex();
      tasks.create({
        id,
        kind: "operation",
        actor: "host",
        status: "active",
        activity: "running",
        repoId: null,
        prompt: "",
        title,
        deviceId: device ?? null,
      });
      const run = (async () => {
        let ok = false;
        try {
          ok = device
            ? (await work.ask(device, "inf:sign-ins:install-client", [client])) === true
            : await installClient(client);
          if (device) await services.deviceSignIns.refresh(device);
        } catch {
          ok = false;
        }
        if (tasks.get(id)?.status === "active")
          tasks.close(id, {
            actor: "host",
            status: ok ? "done" : "dropped",
            reason: ok ? "settled" : "failed",
            text: ok ? m.accountsClientReady() : m.accountsInstallFailed(),
          });
        return ok;
      })().finally(() => running.delete(key));
      running.set(key, run);
      return run;
    },
  };
}

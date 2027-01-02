import { execFile } from "node:child_process";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import type { CustodySlot } from "@core/secrets/custody";
import { createLinuxSecretCustody, loadLibsecretApi } from "../../src/main/host/linuxSecretCustody";
import { linuxStoreInstall } from "../../src/main/host/linuxStoreInstall";
import { type AgentCall, fromLine, toLine } from "../../tests/helpers/keyringAgent";

/**
 * Serves one disposable Linux session's real GNOME Keyring to the phones'
 * cards-keyring part, through the app's own adapter
 * (docs/testing/real-keyring-for-the-phones.md). `scripts/linux-secrets/bundle.mjs <folder> scripts/linux-keyring/agent.ts` packs it.
 */
const native = loadLibsecretApi();
if (!native) throw new Error("This computer has no Secret Service library");
const custody = createLinuxSecretCustody(native, { store: "Infinitary Secrets (development)" });

const calls: Record<AgentCall, (...args: never[]) => Promise<unknown>> = {
  read: (slot: CustodySlot) => custody.read(slot),
  write: (slot: CustodySlot, bytes: Buffer) => custody.write(slot, bytes),
  remove: async (slot: CustodySlot) => custody.remove?.(slot),
  setup: async () => custody.setup?.(),
  offered: () => custody.keyringPassword.offered(),
  locked: async () => custody.keyringPassword.locked?.(),
  open: (password: Buffer, create: boolean) => custody.keyringPassword.open(password, create),
  storeInstall: () => linuxStoreInstall(true),
  // The line as the phone shows it, run as its person would on that computer.
  install: async (line: string) => {
    await promisify(execFile)("sh", ["-c", line]);
  },
  // The bus starts it again at the next reading, with its keyring locked.
  endKeyring: async () => {
    await promisify(execFile)("pkill", ["-f", "gnome-keyring-daemon"]);
  },
  // Locked while it runs, through the Secret Service's own method.
  lock: async () => {
    await promisify(execFile)("gdbus", [
      "call",
      "--session",
      "--dest=org.freedesktop.secrets",
      "--object-path=/org/freedesktop/secrets",
      "--method=org.freedesktop.Secret.Service.Lock",
      "['/org/freedesktop/secrets/collection/login']",
    ]);
  },
};

for await (const line of createInterface({ input: process.stdin })) {
  const { id, name, args } = fromLine(line) as { id: number; name: AgentCall; args: never[] };
  const values = Object.values(args) as never[];
  calls[name](...values).then(
    (answer) => process.stdout.write(toLine({ id, answer })),
    (error: Error) => process.stdout.write(toLine({ id, error: error.message })),
  );
}

import type { ExecFace, Launch, Launcher } from "../../lib/client.ts";
import { EnvironmentError, type Failure, providerFailed } from "../../lib/protocol.ts";
import { refuseName } from "../windows/exec.ts";
import { gitPath, NEEDS_GIT } from "../windows/gitForWindows.ts";
import type { Asked, ExecGate } from "./gate.ts";

/** One argument with a space in it, so that no rule of Windows' for joining words touches what it names. */
const START =
  'exec /bin/sh "$WORKENV_SCRIPT" "$WORKENV_GATE_FILE" exec --failure-file /dev/null "$WORKENV_ASKED" -- asked';

/**
 * The exec face for the process that holds the gate, on Windows. It runs the
 * same `exec.sh`, in Git's own shell. The words and values stay in this
 * process, since a program of Windows and a shell disagree on how a command
 * line splits. Windows ends a program without telling it, so the gate is told
 * of an end its caller asks for.
 */
export class GateFace implements ExecFace {
  readonly program: { command: string; args: readonly string[] };
  readonly #gate: ExecGate;
  readonly #shell: () => string | undefined;
  readonly #asked = new WeakMap<Launch, Asked>();

  constructor(gate: ExecGate, script: string, shell: () => string | undefined) {
    this.#gate = gate;
    this.#shell = shell;
    // Git starts its own shell by this name, and quotes for it.
    this.program = { command: "sh", args: [gitPath(script), gitPath(gate.path)] };
  }

  async open(id: string): Promise<Launcher> {
    const shell = this.#shell();
    if (!shell) {
      throw new EnvironmentError({
        kind: "provider",
        field: NEEDS_GIT,
        message: "Git for Windows is not installed, and a command needs its shell",
        retry: false,
      });
    }
    const [script = "", gate = ""] = this.program.args;
    return (words, values) => {
      for (const name of Object.keys(values)) refuseName(name);
      const asked = this.#gate.ask(id, words, values);
      const env = { WORKENV_SCRIPT: script, WORKENV_GATE_FILE: gate, WORKENV_ASKED: asked.ticket };
      const launch = { command: shell, args: ["-c", START], env };
      this.#asked.set(launch, asked);
      return launch;
    };
  }

  async failure(_id: string, _code: number | null, launch: Launch): Promise<Failure | undefined> {
    const asked = this.#asked.get(launch);
    asked?.forget();
    if (asked?.end === "told") return undefined;
    return asked?.end ?? providerFailed("the driver ended", true).failure;
  }

  stop(launch: Launch): void {
    this.#asked.get(launch)?.stop();
  }
}

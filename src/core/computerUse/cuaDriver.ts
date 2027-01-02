import { type ChildProcess, spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { hostEnv } from "../hostEnv";
import { removeAll } from "../removeWhole";
import {
  type ComputerUseAdapter,
  type ToolAct,
  type ToolActed,
  ToolGone,
  ToolRefused,
  type ToolSession,
  type ToolUse,
  type ToolWindow,
  type WindowTarget,
} from "./adapter";
import { askDaemon, factsOf } from "./cuaWire";
import { type MacProgram, readPrograms } from "./macApps";
import { readKeys } from "./rules";
import { type CopyPrograms, ToolCopy, type ToolRelease } from "./toolCopy";

/**
 * Cua Driver (github.com/trycua/cua, MIT), the first computer use tool
 * (docs/computer-use.md, "Cua Driver"). Each task gets a daemon of its own,
 * bounded by the driver's capability manifest to the task's one app, so the
 * driver refuses another app even if Infinitary asked for it. It runs under
 * its own name for macOS's permissions, reports nothing and never updates
 * itself.
 */

/** The one release this build uses; only an Infinitary update changes it. */
export const CUA_RELEASE: ToolRelease = {
  version: "0.91.1",
  url: "https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.91.1/cua-driver-rs-0.91.1-darwin-universal.tar.gz",
  bytes: 62_502_090,
  sha256: "9168652cbe3f74277ff4a3d43421f5e94e9624bb3b7cc4ef7f069ae1189307b8",
  app: "CuaDriver.app",
  // Cua AI, Inc.'s Developer ID: its bundle id, Apple's chain and its team.
  // i18n-exempt: codesign's requirement language
  signer:
    'anchor apple generic and identifier "com.trycua.driver" and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "YCK386LBJ7"',
};

/** Everything a daemon may be asked; any other tool of the driver's is refused by the driver. */
export const CUA_TOOLS = [
  "check_permissions",
  "list_windows",
  "get_window_state",
  "screen_lock",
  "launch_app",
  "click",
  "hover",
  "drag",
  "scroll",
  "set_value",
  "type_text",
  "press_key",
  "invoke_menu",
  "bring_to_front",
] as const;
type CuaTool = (typeof CUA_TOOLS)[number];

/** The calls that only read, whose error leaves nothing in doubt. */
const READS: ReadonlySet<CuaTool> = new Set([
  "check_permissions",
  "list_windows",
  "get_window_state",
  "screen_lock",
]);

const START_MS = 15_000;
const CALL_MS = 40_000;
const END_MS = 2_000;

/** The driver's own limits for one daemon: this app, these tools, pictures in this folder, one day. */
export function manifestFor(use: ToolUse): Record<string, unknown> {
  return {
    version: 3,
    expires_after: "24h",
    idle_timeout: "24h",
    allow: [...CUA_TOOLS],
    resources: {
      apps: [{ bundle_id: use.app, launch: true }],
      desktop: { display: false },
      files: { write: [{ dir: use.pictures, recursive: false }] },
    },
  };
}

/** The apps the driver leaves out of every reading and action, whatever the manifest says. */
export function exclusionsFor(use: ToolUse): Record<string, unknown> {
  return {
    excluded_apps: {
      // The driver's own list beside ours: it also knows them by their program's name.
      password_managers: true,
      exclude_bundle_ids: [...use.excludedApps],
      exclude_pids: [...use.excludedPids],
    },
  };
}

/** The daemon's environment: Infinitary's folder for its state, and nothing reported. */
export function cuaEnv(home: string, policyFile: string): NodeJS.ProcessEnv {
  return hostEnv({
    HOME: home,
    CUA_HOME: home,
    CUA_DRIVER_RS_HOME: home,
    CUA_DRIVER_TELEMETRY_HOME: home,
    DO_NOT_TRACK: "1",
    CUA_TELEMETRY: "0",
    CUA_TELEMETRY_ENABLED: "0",
    CUA_DRIVER_RS_TELEMETRY_ENABLED: "0",
    CUA_DRIVER_DISABLE_UNRESTRICTED: "1",
    CUA_DRIVER_POLICY_FILE: policyFile,
  });
}

/** What a test replaces: the copy's programs, the process table and the start of a program. */
export type CuaPrograms = {
  copy?: CopyPrograms;
  processes?: () => Promise<MacProgram[]>;
  spawn?: (file: string, args: string[], env: NodeJS.ProcessEnv) => ChildProcess;
  /** A negative number is a whole process group, as `process.kill` takes it. */
  kill?: (pid: number, signal: NodeJS.Signals) => void;
};

export class CuaDriver implements ComputerUseAdapter {
  readonly id = "cua";
  // i18n-exempt: a product's name
  readonly name = "Cua Driver";
  readonly version = CUA_RELEASE.version;
  private readonly copy: ToolCopy;
  /** The daemons started here, by their program's number. */
  private readonly own = new Set<number>();

  constructor(
    private readonly dir: string,
    private readonly programs: CuaPrograms = {},
  ) {
    this.copy = new ToolCopy(join(dir, "copy"), CUA_RELEASE, programs.copy);
  }

  present(): Promise<boolean> {
    return this.copy.present();
  }

  async install(): Promise<void> {
    await this.copy.install();
  }

  async remove(): Promise<void> {
    await this.copy.remove();
    // The driver's state goes with its copy.
    removeAll(join(this.dir, "home"));
  }

  async start(use: ToolUse, signal: AbortSignal): Promise<ToolSession> {
    // The signature is asked again at every start: a copy changed since then never runs.
    const app = await this.copy.install();
    signal.throwIfAborted();
    const home = join(this.dir, "home");
    await mkdir(home, { recursive: true, mode: 0o700 });
    // A socket's path holds 103 bytes, which Infinitary's own folder can pass.
    const run = await mkdtemp(join(tmpdir(), "inf-cua-"));
    const files = {
      socket: join(run, "s"),
      manifest: join(run, "m.json"),
      policy: join(run, "p.json"),
    };
    await writeFile(files.manifest, JSON.stringify(manifestFor(use)), { mode: 0o600 });
    await writeFile(files.policy, JSON.stringify(exclusionsFor(use)), { mode: 0o600 });
    if (signal.aborted) removeAll(run);
    signal.throwIfAborted();
    const child = (this.programs.spawn ?? spawnDaemon)(
      join(app, "Contents", "MacOS", "cua-driver"),
      [
        "serve",
        ...["--socket", files.socket],
        ...["--permission-mode", "bounded"],
        ...["--capability-manifest", files.manifest],
        "--approve-capability-manifest",
        "--no-permissions-gate",
        "--no-automation-prompts",
        "--no-overlay",
      ],
      cuaEnv(home, files.policy),
    );
    const { pid } = child;
    if (pid !== undefined) this.own.add(pid);
    const ended = new Promise<void>((done) => {
      const over = () => {
        if (pid !== undefined) {
          this.own.delete(pid);
          // The driver runs as a child of the program started here, which can end before it.
          this.kill(-pid, "SIGKILL");
        }
        removeAll(run);
        done();
      };
      child.once("exit", over);
      child.once("error", over);
    });
    const session = new CuaSession(files.socket, ended, async () => {
      if (pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
      for (const signal of ["SIGTERM", "SIGKILL"] as const) {
        this.kill(-pid, signal);
        const late = pause(END_MS, false, { ref: false });
        if (await Promise.race([ended.then(() => true), late])) return;
      }
    });
    // A driver told to end drops what it was asked, so a start given up ends at once.
    signal.addEventListener("abort", () => void session.stop(), { once: true });
    try {
      await this.answers(files.socket, ended, signal);
      return session;
    } catch (error) {
      await session.stop();
      throw error;
    }
  }

  /** Waits until the daemon answers and macOS lets it read and use windows. */
  private async answers(socket: string, ended: Promise<void>, signal: AbortSignal): Promise<void> {
    let over = false;
    void ended.then(() => {
      over = true;
    });
    for (let waited = 0; waited < START_MS; waited += 100) {
      signal.throwIfAborted();
      // i18n-exempt: read by a crewmate's command, in English
      if (over) throw new ToolGone("Cua Driver ended as it started.");
      const answer = await askDaemon(socket, { method: "metadata" }, 1_000).catch(() => undefined);
      if (answer?.ok === true) {
        const facts = { ...answer, ...(answer.result as Record<string, unknown>) };
        if (facts.driver_version !== CUA_RELEASE.version)
          // i18n-exempt: read by a crewmate's command, in English
          throw new ToolRefused(
            "Cua Driver answered as another version than the one Infinitary placed.",
          );
        return this.permitted(socket);
      }
      await pause(100);
    }
    // i18n-exempt: read by a crewmate's command, in English
    throw new ToolGone("Cua Driver did not answer after it started.");
  }

  /**
   * macOS's two switches, read without asking the person anything. Without
   * them the driver still opens apps and lists windows, so this is asked
   * before the first command, and again at each start.
   */
  private async permitted(socket: string): Promise<void> {
    const facts = factsOf(
      await askDaemon(
        socket,
        { method: "call", name: "check_permissions", args: { prompt: false } },
        CALL_MS,
      ),
    );
    const off = [
      // i18n-exempt: macOS's own names for its switches, read in English
      ...(facts.accessibility === true ? [] : ["Accessibility"]),
      // i18n-exempt: as above
      ...(facts.screen_recording === true ? [] : ["Screen Recording"]),
    ];
    if (off.length)
      // i18n-exempt: read by a crewmate's command, in English
      throw new ToolRefused(
        `macOS does not let Cua Driver work yet: the person turns it on under ${off.join(" and ")} in System Settings, Privacy & Security.`,
      );
  }

  private kill(pid: number, signal: NodeJS.Signals): void {
    try {
      (this.programs.kill ?? process.kill)(pid, signal);
    } catch {
      // It ended by itself.
    }
  }

  async sweep(): Promise<number> {
    // The system names a program's file by its real path.
    const copy = await realpath(this.copy.dir).catch(() => this.copy.dir);
    const programs = await (this.programs.processes ?? readPrograms)();
    const byPid = new Map(programs.map((program) => [program.pid, program]));
    // The daemon starts itself again under its own name, so a child of ours is ours too.
    const started = (program: MacProgram): boolean => {
      const seen = new Set<number>();
      for (
        let at: MacProgram | undefined = program;
        at && !seen.has(at.pid);
        at = byPid.get(at.parent)
      ) {
        if (this.own.has(at.pid)) return true;
        seen.add(at.pid);
      }
      return false;
    };
    const strays = programs.filter(
      (program) => program.path.startsWith(`${copy}/`) && !started(program),
    );
    // Killed, not asked: nothing here started it, so nothing of it is waited for.
    for (const { pid } of strays) this.kill(pid, "SIGKILL");
    return strays.length;
  }
}

function spawnDaemon(file: string, args: string[], env: NodeJS.ProcessEnv): ChildProcess {
  // A process group of its own, so that ending it ends the child it runs the driver in.
  return spawn(file, args, { env, stdio: "ignore", cwd: env.HOME, detached: true });
}

class CuaSession implements ToolSession {
  constructor(
    private readonly socket: string,
    readonly ended: Promise<void>,
    readonly stop: () => Promise<void>,
  ) {}

  private async call(
    name: CuaTool,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return factsOf(
      await askDaemon(this.socket, { method: "call", name, args }, CALL_MS),
      !READS.has(name),
    );
  }

  async launch(app: string): Promise<void> {
    await this.call("launch_app", { bundle_id: app });
  }

  async windows(pid: number): Promise<ToolWindow[]> {
    const { windows } = await this.call("list_windows", { pid });
    return (Array.isArray(windows) ? windows : []).flatMap((window) =>
      Number.isSafeInteger(window?.window_id) &&
      Number.isSafeInteger(window?.pid) &&
      isWindow(window)
        ? [
            {
              id: window.window_id,
              pid: window.pid,
              title: String(window.title ?? ""),
              onScreen: window.is_on_screen === true,
              minimized: window.minimized === true,
            },
          ]
        : [],
    );
  }

  async outline({ pid, window }: WindowTarget, find?: string) {
    const state = await this.call("get_window_state", {
      pid,
      window_id: window,
      include_screenshot: false,
      ...(find ? { query: find } : {}),
    });
    return {
      snapshot: String(state.snapshot_id ?? ""),
      lines: String(state.tree_markdown ?? ""),
      cut: state.truncated === true,
    };
  }

  async picture({ pid, window }: WindowTarget, file: string) {
    const state = await this.call("get_window_state", {
      pid,
      window_id: window,
      include_accessibility_tree: false,
      include_screenshot: true,
      screenshot_out_file: file,
    });
    return {
      width: Number(state.screenshot_width ?? 0),
      height: Number(state.screenshot_height ?? 0),
    };
  }

  async act(target: WindowTarget, act: ToolAct, foreground: boolean): Promise<ToolActed> {
    const [tool, args] = callFor(target, act);
    // Only set_value has no way to bring a window forward.
    const delivery =
      tool === "set_value" ? {} : { delivery_mode: foreground ? "foreground" : "background" };
    return acted(await this.call(tool, { ...args, ...delivery }));
  }

  async front({ pid, window }: WindowTarget): Promise<ToolActed> {
    return acted(await this.call("bring_to_front", { pid, window_id: window }));
  }

  async screen() {
    const { state } = await this.call("screen_lock", {});
    return state === "locked" || state === "unlocked" ? state : "unknown";
  }
}

/** Rows too small or on a layer of their own, such as a menu's shadow, are not windows a person sees. */
function isWindow(window: { bounds?: { width?: unknown; height?: unknown }; layer?: unknown }) {
  const { width, height } = window.bounds ?? {};
  const layer = Number(window.layer ?? 0);
  return Number(width ?? 99) >= 40 && Number(height ?? 99) >= 40 && (layer === 0 || layer === 8);
}

function acted(facts: Record<string, unknown>): ToolActed {
  const sure = facts.effect === undefined || facts.effect === "confirmed";
  return sure
    ? { effect: "done" }
    : {
        effect: "unconfirmed",
        ...(typeof facts.summary === "string" ? { note: facts.summary.slice(0, 200) } : {}),
      };
}

/** One action as the driver's own tool and arguments. */
export function callFor(
  { pid, window }: WindowTarget,
  act: ToolAct,
): [CuaTool, Record<string, unknown>] {
  const at = act.row ? { pid, element_token: act.row } : { pid, window_id: window };
  switch (act.verb) {
    case "click":
      return [
        "click",
        {
          ...at,
          ...(act.at && !act.row ? act.at : {}),
          ...(act.button === "right"
            ? act.row
              ? { action: "show_menu" }
              : { button: "right" }
            : {}),
          ...(act.double ? { count: 2 } : {}),
        },
      ];
    case "hover":
      return ["hover", { pid, window_id: window, ...act.at }];
    case "drag":
      return [
        "drag",
        {
          pid,
          window_id: window,
          from_x: act.at.x,
          from_y: act.at.y,
          to_x: act.to.x,
          to_y: act.to.y,
        },
      ];
    case "scroll":
      return [
        "scroll",
        {
          ...at,
          ...(act.at && !act.row ? act.at : {}),
          direction: act.direction,
          amount: act.amount ?? 3,
        },
      ];
    case "fill":
      return ["set_value", { ...at, value: act.text }];
    case "type":
      return ["type_text", { ...at, text: act.text }];
    case "press": {
      const keys = readKeys(act.keys) ?? { key: act.keys, modifiers: [] };
      return ["press_key", { ...at, ...keys }];
    }
    case "menu":
      return ["invoke_menu", { pid, window_id: window, path: act.path }];
  }
}

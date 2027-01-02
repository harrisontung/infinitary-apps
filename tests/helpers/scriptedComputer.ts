import {
  type ComputerUseAdapter,
  type ToolAct,
  type ToolActed,
  ToolGone,
  type ToolSession,
  type ToolUse,
  type ToolWindow,
  type WindowTarget,
} from "../../src/core/computerUse/adapter";
import type { MacApp } from "../../src/core/computerUse/macApps";

/** A computer that exists only in a test: its apps, their programs and windows. */
export type ScriptedApp = MacApp & { windows: { id: number; pid: number; title: string }[] };

export function scriptedApp(
  bundleId: string,
  name: string,
  pid: number,
  ...windows: number[]
): ScriptedApp {
  return {
    bundleId,
    name,
    path: `/Applications/${name}.app`,
    pids: pid ? [pid] : [],
    windows: windows.map((id) => ({ id, pid, title: `${name} ${id}` })),
  };
}

export type ScriptedCall = {
  task: string;
  app: string;
  tool: string;
  pid?: number;
  window?: number;
  act?: ToolAct;
  foreground?: boolean;
  file?: string;
};

/**
 * A computer use tool with no screen behind it. It does what it is told and
 * nothing more, writes down every call, and lets a test hold, fail or end one.
 */
export class ScriptedComputer implements ComputerUseAdapter {
  readonly id = "scripted";
  readonly name = "The tool";
  readonly version = "1";
  readonly calls: ScriptedCall[] = [];
  readonly sessions: { use: ToolUse; end: () => void; over: boolean }[] = [];
  copy = false;
  sweeps = 0;
  locked = false;
  /** Runs before a call does anything; a promise holds it, an error fails it. */
  before: (call: ScriptedCall) => void | Promise<void> = () => undefined;
  acted: ToolActed = { effect: "done" };
  writePicture: (file: string) => void = () => undefined;

  constructor(public apps: ScriptedApp[]) {}

  present = async () => this.copy;
  /** Runs before the copy is in place; a promise holds the download. */
  placing: () => void | Promise<void> = () => undefined;
  async install() {
    await this.placing();
    this.copy = true;
  }
  async remove() {
    this.copy = false;
  }
  async sweep() {
    this.sweeps += 1;
    return 0;
  }
  acts(): ScriptedCall[] {
    return this.calls.filter(({ tool }) => tool === "act");
  }

  async start(use: ToolUse, signal: AbortSignal): Promise<ToolSession> {
    await this.called({ task: use.task, app: use.app, tool: "start" });
    signal.throwIfAborted();
    let finish = () => {};
    const ended = new Promise<void>((done) => {
      finish = done;
    });
    const session = {
      use,
      over: false,
      end: () => {
        session.over = true;
        finish();
      },
    };
    this.sessions.push(session);
    const call = (tool: string, more: Partial<ScriptedCall> = {}) => {
      if (session.over) throw new ToolGone("it ended");
      return this.called({ task: use.task, app: use.app, tool, ...more });
    };
    const at = ({ pid, window }: WindowTarget) => ({ pid, window });
    return {
      ended,
      launch: async (app) => {
        await call("launch", { app });
        const found = this.apps.find(({ bundleId }) => bundleId === app);
        if (!found) return;
        found.pids = [900];
        found.windows = [{ id: 901, pid: 900, title: "New" }];
      },
      windows: async (pid) => {
        await call("windows", { pid });
        // Every window of the computer: the owner never takes the tool's word for whose it is.
        return this.apps.flatMap(({ windows }) =>
          windows.map((window): ToolWindow => ({ ...window, onScreen: true, minimized: false })),
        );
      },
      outline: async (target) => {
        await call("outline", at(target));
        return {
          snapshot: `s${this.calls.length}`,
          lines: '- [1] button "Save"\n  - [2] text field "Name"',
          cut: false,
        };
      },
      picture: async (target, file) => {
        await call("picture", { ...at(target), file });
        this.writePicture(file);
        return { width: 200, height: 100 };
      },
      act: async (target, act, foreground) => {
        await call("act", { ...at(target), act, foreground });
        return this.acted;
      },
      front: async (target) => {
        await call("front", at(target));
        return { effect: "done" };
      },
      screen: async () => {
        await call("screen");
        return this.locked ? "locked" : "unlocked";
      },
      stop: async () => session.end(),
    };
  }

  private async called(call: ScriptedCall): Promise<void> {
    this.calls.push(call);
    await this.before(call);
  }
}

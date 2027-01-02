import type { ComputerAct } from "@shared/computerUse";

/**
 * What a computer use tool must do for Infinitary (docs/computer-use.md,
 * "The adapter contract"). An adapter only carries a call to its tool and
 * the tool's answer back: which app, whose turn, what is refused and what
 * an unanswered action means are the owner's (`owner.ts`), so a second tool
 * brings no second set of rules.
 */
export interface ComputerUseAdapter {
  readonly id: string;
  /** The tool's name as a person knows it. */
  readonly name: string;
  /** The one version this build of Infinitary uses. */
  readonly version: string;
  /** Whether anything of Infinitary's copy is on the disk or on its way there. */
  present(): Promise<boolean>;
  /** Puts the pinned version in place, checked; at once when it already is. */
  install(): Promise<void>;
  /** Ends an install under way and deletes Infinitary's copy; throws while anything of it stays. */
  remove(): Promise<void>;
  /** Starts the tool for one task, able to reach `app` alone. */
  start(use: ToolUse, signal: AbortSignal): Promise<ToolSession>;
  /** Ends every running program of Infinitary's copy that no live session started, and says how many. */
  sweep(): Promise<number>;
}

export type ToolUse = {
  task: string;
  /** The one app, by its bundle id. */
  app: string;
  /** The only folder the tool may write a picture to. */
  pictures: string;
  /** Apps the tool must never read or touch, whatever it is asked. */
  excludedApps: readonly string[];
  excludedPids: readonly number[];
};

export type ToolWindow = {
  id: number;
  pid: number;
  title: string;
  onScreen: boolean;
  minimized: boolean;
};

export type WindowTarget = { pid: number; window: number };

export type ToolOutline = {
  /** What makes this outline's rows addressable until the next one of its window. */
  snapshot: string;
  /** Lines whose controls start with their row number, such as `[12]`. */
  lines: string;
  cut: boolean;
};

/** An act as the tool gets it: a ref already turned into the outline row it names. */
export type ToolAct = ComputerAct & { row?: string };

export type ToolActed = {
  /** `unconfirmed`: sent, and the tool could not see that it took. */
  effect: "done" | "unconfirmed";
  note?: string;
};

export interface ToolSession {
  /** Settles when the tool's program ended, however it did. */
  readonly ended: Promise<void>;
  launch(app: string): Promise<void>;
  windows(pid: number): Promise<ToolWindow[]>;
  outline(target: WindowTarget, find?: string): Promise<ToolOutline>;
  /** Writes one window's picture to `file`. */
  picture(target: WindowTarget, file: string): Promise<{ width: number; height: number }>;
  /** `foreground`: the task holds the pointer and keyboard, so the window may come forward. */
  act(target: WindowTarget, act: ToolAct, foreground: boolean): Promise<ToolActed>;
  front(target: WindowTarget): Promise<ToolActed>;
  screen(): Promise<"locked" | "unlocked" | "unknown">;
  /** Ends the program; settles once it is gone. */
  stop(): Promise<void>;
}

/** The tool said no and did nothing. `needsFront`: it would work with the window in front. */
export class ToolRefused extends Error {
  override name = "ToolRefused";
  constructor(
    message: string,
    readonly needsFront = false,
  ) {
    super(message);
  }
}

/** The tool ended, or never answered: what it was asked may or may not have happened. */
export class ToolGone extends Error {
  override name = "ToolGone";
}

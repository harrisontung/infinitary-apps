/**
 * Computer use (docs/computer-use.md): one task sees and uses one app on the
 * computer it runs on, through a tool someone else makes. What crosses
 * between the command in a crewmate's shell and the app that owns the tool.
 */

/** The command in a crewmate's shell (docs/axi-commands/computer-command.md). */
export const COMPUTER_COMMAND = "infinitary-computer-axi";

/** The longest a `wait` looks, in seconds: a command answers within its minute. */
export const COMPUTER_WAIT_MAX_SECONDS = 30;

export const SCROLL_DIRECTIONS = ["up", "down", "left", "right"] as const;
export type ScrollDirection = (typeof SCROLL_DIRECTIONS)[number];

/** A point in the pixels of a window's latest picture. */
export type PicturePoint = { x: number; y: number };

/** One action in a window of the task's app. A ref is the latest outline's, such as `g3:e12`. */
export type ComputerAct = { window?: number } & (
  | { verb: "click"; ref?: string; at?: PicturePoint; button?: "right"; double?: boolean }
  | { verb: "hover"; at: PicturePoint }
  | { verb: "drag"; at: PicturePoint; to: PicturePoint }
  | {
      verb: "scroll";
      direction: ScrollDirection;
      amount?: number;
      ref?: string;
      at?: PicturePoint;
    }
  | { verb: "fill"; ref: string; text: string }
  | { verb: "type"; text: string; ref?: string }
  | { verb: "press"; keys: string; ref?: string }
  | { verb: "menu"; path: string[] }
);

export type ComputerOpInput = {
  "computer.status": Record<string, never>;
  "computer.apps": Record<string, never>;
  "computer.open": { app: string; reason: string };
  "computer.windows": Record<string, never>;
  "computer.snapshot": { window?: number; find?: string };
  "computer.screenshot": { window?: number; reason: string };
  "computer.act": ComputerAct;
  "computer.wait": { seconds: number; text?: string; window?: number };
  "computer.front": { window?: number; reason: string };
  "computer.close": Record<string, never>;
  "computer.stop": Record<string, never>;
};

export type ComputerOp = keyof ComputerOpInput;

export type ComputerAnswer = {
  /** What happened, or why nothing did. */
  text?: string;
  /** `locked`: the organization's policy; `unknown`: an action whose outcome nobody knows. */
  refused?: "refused" | "invalid" | "locked" | "unknown";
  /** Facts the command prints as they are. */
  data?: Record<string, unknown>;
  /** A window's outline, the app's own words. */
  outline?: string;
  next?: string[];
};

import type { HostPanelCapture, HostPresence } from "@core/host";
import type { SecretClipboard } from "@core/secrets/clipboard";
import { AskedInstall } from "@core/update/homeUpdate";
import type { UpdateChecker } from "@core/update/updateChecker";
import type { PushChannel } from "@shared/ipc";
import type { OwnWindowAnswer, OwnWindowAsk } from "@shared/ownWindow";
import { SECRET_COPY_WORDS } from "@shared/secrets";
import type { UpdateStatus } from "@shared/update";
import type { CommandStarter } from "./commandStarter";
import type { LocalWindow } from "./view/localWindow";

/** What only this program, in the person's session, can do for a first mate a command started. */
export type OwnProgram = {
  /** This program's own Dock icon and login item. */
  presence: HostPresence;
  /** This program's own file picker, over its window. */
  chooseFiles: (options: { multiple: boolean }) => Promise<string[]>;
  /** This program's own pickers for a Secrets backup's or restore's two files, over its window (`chooseSecretRecoveryPaths`). */
  chooseRecoveryPaths?: (
    step: "save" | "restore",
  ) => Promise<{ archive: string; key: string } | "cancelled" | "no-window">;
  /** A picture of one panel as this program's window draws it (`HostPanelCapture`). */
  capturePanel?: HostPanelCapture["capturePanel"];
  /**
   * This program's own Copy value writer (`HostCapabilities.secrets.clipboard`),
   * which writes on the person's own display for a first mate that cannot
   * (`window-secret-copy.md`); absent, such a copy writes nothing.
   */
  secretClipboard?: SecretClipboard;
  /**
   * Lets the first mate's Windows prompt take the front from this program,
   * and answers the native handle of the window it belongs to
   * (`window-confirmation-owner.md`); absent or null where none is open.
   */
  confirmationWindow?: () => number | null;
};

/**
 * What the window beside a command's first mate (./besideWindow.ts) answers
 * it from this program, in the person's session (docs/run.md, "The window
 * opened beside it"): a file picker, Start at login, this computer's own
 * update, a panel's picture and a secret's copy.
 */
export class BesideAnswers {
  /** An update a paired view started through the first mate, installed here (`ownUpdate`). */
  readonly asked: AskedInstall;

  /** `secretCopy` writes and clears the Copy value this program holds for its first mate; the window closes it. */
  constructor(
    private readonly options: {
      beside: OwnProgram & { starter?: Pick<CommandStarter, "atLogin"> };
      /** This program's own update checker. */
      updates: UpdateChecker;
      /** Hands a push to this computer's windows. */
      broadcast: (channel: PushChannel, payload: unknown) => void;
    },
    private readonly secretCopy:
      | {
          write: (ref: string, value: Buffer) => Promise<string | null>;
          clear: () => Promise<void>;
        }
      | undefined,
    private readonly window: () => Pick<LocalWindow, "dispatch" | "inReach">,
  ) {
    this.asked = new AskedInstall(options.updates);
  }

  /** Answers one thing the first mate asked of this computer's window, from this program. */
  async answer(id: string, ask: OwnWindowAsk): Promise<void> {
    const { presence, chooseFiles } = this.options.beside;
    let answer: OwnWindowAnswer;
    try {
      if (ask.kind === "start-at-login") {
        // Start at login starts the command where this window starts it, never the window.
        const login = this.options.beside.starter?.atLogin ?? {
          get: () => presence.getStartAtLogin(),
          set: (enabled: boolean) => presence.setStartAtLogin(enabled),
        };
        if (ask.set !== undefined) await login.set(ask.set);
        answer = { kind: "start-at-login", enabled: login.get() };
      } else if (ask.kind === "update")
        answer = { kind: "update", status: await this.ownUpdate(ask) };
      else if (ask.kind === "capture-panel")
        answer = { kind: "capture-panel", picture: await this.panelPicture(ask) };
      else if (ask.kind === "secrets-recovery") {
        const choose = this.options.beside.chooseRecoveryPaths;
        answer = {
          kind: "secrets-recovery",
          paths: choose ? await choose(ask.step) : "no-window",
        };
      } else if (ask.kind === "secret-copy")
        answer = { kind: "secret-copy", written: await this.writeSecretCopy(ask) };
      else if (ask.kind === "confirmation-window")
        answer = {
          kind: "confirmation-window",
          window: this.options.beside.confirmationWindow?.() ?? null,
        };
      else answer = { kind: "choose-files", paths: await chooseFiles({ multiple: ask.multiple }) };
    } catch (error) {
      answer = { kind: "failed", message: (error as Error).message };
    }
    await this.window()
      .dispatch("inf:own-window:answer", [id, answer])
      .catch(() => {
        // The first mate left: its ask ended with the connection.
      });
  }

  /**
   * Copy value's write or clear for the first mate, with this program's own
   * writer (`window-secret-copy.md`): the value is taken once by the ask's
   * token, written, and zero-filled. A write that may have changed the
   * clipboard throws, so the first mate ends the copy `unknown`.
   */
  private async writeSecretCopy(
    ask: Extract<OwnWindowAsk, { kind: "secret-copy" }>,
  ): Promise<boolean> {
    if (ask.step === "clear") {
      await this.secretCopy?.clear();
      return false;
    }
    if (!this.secretCopy || !ask.token) return false;
    const { value } = await this.window().dispatch("inf:own-window:secret-copy", [ask.token]);
    const bytes = Buffer.from(value, "base64");
    try {
      const failed = await this.secretCopy.write("beside", bytes);
      if (failed === SECRET_COPY_WORDS.unknown) throw new Error(failed);
      return failed === null;
    } finally {
      bytes.fill(0);
    }
  }

  /**
   * One panel's picture for the first mate's crewmate: only this program
   * draws the panels, so the capture is taken here (docs/personal-panels.md,
   * "Placed on the rail"). Its PNG goes as base64, which the answer's
   * connection sends in parts when it is longer than a frame.
   */
  private async panelPicture(
    ask: Extract<OwnWindowAsk, { kind: "capture-panel" }>,
  ): Promise<Extract<OwnWindowAnswer, { kind: "capture-panel" }>["picture"]> {
    const capture = this.options.beside.capturePanel;
    if (!capture) return "no-window";
    const shot = await capture({ panelId: ask.panelId, theme: ask.theme });
    if (shot === null) return "no-panel";
    if (shot === "no-window") return shot;
    return { png: shot.png.toString("base64"), width: shot.width, height: shot.height };
  }

  /**
   * This Mac's own update, asked by its first mate for a paired view
   * (docs/view.md, "Updating the first mate's computer"): this window
   * installs it as its own Update button does, saving the crew's work first,
   * and its notice opens, naming the view, so someone here can still choose
   * Update later. A window that does not install updates answers its first
   * mate's own status, which never offers one from here.
   */
  private async ownUpdate(ask: Extract<OwnWindowAsk, { kind: "update" }>): Promise<UpdateStatus> {
    const { step, from } = ask;
    const { updates } = this.options;
    if (step === "install") {
      this.asked.start(from);
      if (from) this.options.broadcast("inf:update:asked", { from });
    }
    if (step === "later") await this.asked.later();
    if (step === "check") await updates.checkNow();
    if (step === "channel" && ask.channel) {
      if (!updates.setChannel)
        throw new Error("This installation does not support changing its update channel here.");
      await updates.setChannel(ask.channel);
    }
    return this.withResuming(await this.asked.status());
  }

  /** This window's own update status, with the work the first mate still resumes after one. */
  async withResuming(status: UpdateStatus): Promise<UpdateStatus> {
    if (status.work || !this.window().inReach()) return status;
    try {
      const hold = await this.window().dispatch("inf:update:hold", ["status"]);
      return hold.work ? { ...status, work: hold.work } : status;
    } catch {
      return status;
    }
  }
}

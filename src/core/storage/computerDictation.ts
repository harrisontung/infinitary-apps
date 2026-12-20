import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_DICTATION,
  type DictationKey,
  type DictationSettings,
  dictationSettingsSchema,
} from "@shared/dictation";
import { z } from "zod";

const record = z.object({
  version: z.literal(1),
  choice: dictationSettingsSchema,
  primed: z.boolean(),
});

/**
 * Outside both the first mate's travelling record and the grants replaced on
 * a move. The local core owns it while running (also beside a command), the
 * desktop shell only when this computer runs no first mate.
 */
export class ComputerDictation {
  private readonly path: string;
  private saved: z.infer<typeof record>;

  constructor(
    userData: string,
    key: DictationKey,
    previous?: { choice: DictationSettings; primed: boolean },
  ) {
    this.path = join(userData, "dictation.json");
    this.saved = { version: 1, choice: { ...DEFAULT_DICTATION, key }, primed: false };
    try {
      this.saved = record.parse(JSON.parse(readFileSync(this.path, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        if (previous) this.save({ version: 1, ...previous });
      } else {
        // Never reopen the microphone on the strength of an unreadable switch.
        this.saved.choice.enabled = false;
      }
    }
  }

  get choice(): DictationSettings {
    return this.saved.choice;
  }

  get primed(): boolean {
    return this.saved.primed;
  }

  set(choice: DictationSettings): void {
    this.save({ ...this.saved, choice });
  }

  prime(): void {
    if (this.choice.enabled && !this.primed) this.save({ ...this.saved, primed: true });
  }

  private save(next: z.infer<typeof record>): void {
    const pending = `${this.path}.tmp`;
    writeFileSync(pending, `${JSON.stringify(next)}\n`, { mode: 0o600 });
    renameSync(pending, this.path);
    this.saved = next;
  }
}

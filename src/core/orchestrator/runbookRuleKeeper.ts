import { type RunbookRule, runsAtOnce } from "@shared/runbookRules";
import type {
  RuleState,
  ScheduleRecord,
  ScheduleSpec,
  ScheduleStore,
} from "../storage/scheduleStore";
import { computeNextFire, specKey } from "./scheduleTimes";

/**
 * Why an edit or delete of a brought rule is refused: the runbook that
 * brought it, by its name, owns it (docs/automation.md, "Rules a runbook brings").
 */
export function broughtRuleRefusal(runbook: string): string {
  // i18n-exempt: served to the first mate's schedule tools; Settings offers no edit or delete for this rule
  return `This automation comes with the ${runbook} runbook, so it cannot be edited or deleted. Pause it, or turn the runbook off in Settings, Runbooks.`;
}

/**
 * What the runbooks bring at one read (docs/automation.md, "Rules a runbook
 * brings"): each built-in or personal runbook that serves, by the id it
 * serves under (the built-in a copy replaces, or its own), with its name;
 * and each rule their folders bring, by the id it keeps (`runbookRuleId`).
 */
export type RunbookRuleSet = {
  serving: ReadonlyMap<string, string>;
  rules: readonly { id: string; runbook: string; rule: RunbookRule }[];
};

/** What the keeper needs from the Scheduler, the rules' one writer, which it works for. */
export type RunbookRuleKeeperHost = {
  store: ScheduleStore;
  now: () => number;
  /** Absent, no runbook brings or keeps a rule. */
  rules: (() => RunbookRuleSet) | undefined;
  /** Take back a rule's unsent deliveries, as an edit does. */
  recall: (id: string) => void;
  /** Tell the feed what changed. */
  announce: (text: string) => void;
  words: {
    created: (spec: ScheduleSpec, prompt: string) => string;
    saved: (spec: ScheduleSpec, prompt: string) => string;
    cancelled: (prompt: string) => string;
  };
};

/** The Scheduler's part that keeps the rules runbooks bring and tie. */
export class RunbookRuleKeeper {
  /** The serving runbooks' names by the id they serve under, from the last keep. */
  private names = new Map<string, string>();

  constructor(private readonly host: RunbookRuleKeeperHost) {}

  /**
   * Keep the rules the runbooks bring and tie (docs/automation.md, "Rules a
   * runbook brings"), at start, on every switch and on each tick: each rule
   * a serving runbook's folder brings is there, turned on and stamped as the
   * captain's when it arrives, since turning the runbook on is their click,
   * and follows its file after; a rule already there keeps its state, so a
   * paused one stays paused. A rule whose runbook no longer serves or no
   * longer brings it, and a tied rule whose runbook no longer serves, goes:
   * its unsent deliveries are taken back and its runs stay under the 30-day
   * rule ("History and retention"), so a brought rule finds them again if
   * its runbook comes back. A rule anyone made is never taken over, even
   * under an id a runbook's rule would keep.
   */
  keep(options: { trim?: boolean } = {}): void {
    const set = this.host.rules?.();
    if (!set) return;
    const { store } = this.host;
    const now = this.host.now();
    this.names = new Map(set.serving);
    const wanted = new Map(set.rules.map((one) => [one.id, one]));
    for (const record of store.list()) {
      if (!record.runbook) continue;
      const want = record.runbook.key === undefined ? undefined : wanted.get(record.id);
      if (want && want.runbook === record.runbook.id && want.rule.key === record.runbook.key) {
        wanted.delete(record.id);
        this.follow(record, want.rule, now);
      } else if (record.runbook.key !== undefined || !set.serving.has(record.runbook.id)) {
        this.host.recall(record.id);
        store.removeKeepingRuns(record.id);
        this.host.announce(this.host.words.cancelled(record.prompt));
      }
    }
    for (const { id, runbook, rule } of wanted.values()) {
      if (store.get(id)) continue;
      const spec: ScheduleSpec = runsAtOnce(rule.spec) ? { kind: "once", at: now } : rule.spec;
      const passed = spec.kind === "once" && spec.at < now;
      store.insert({
        id,
        spec,
        prompt: rule.prompt,
        nextFire: spec.kind === "once" ? spec.at : computeNextFire(spec, now),
        createdAt: now,
        captainRequested: true,
        name: rule.name,
        state: passed ? "completed" : "enabled",
        revision: 1,
        runbook: { id: runbook, key: rule.key },
      });
      this.host.announce(this.host.words.created(spec, rule.prompt));
    }
    if (options.trim !== false) store.trimRemovedRuns(now);
  }

  /**
   * A brought rule takes its file's name, schedule and prompt: a change is a
   * new revision that takes back unsent deliveries and keeps the rule's
   * state. A once rule whose file names no time keeps the time it was
   * brought at.
   */
  private follow(record: ScheduleRecord, rule: RunbookRule, now: number): void {
    const spec: ScheduleSpec = runsAtOnce(rule.spec)
      ? record.spec.kind === "once"
        ? record.spec
        : { kind: "once", at: now }
      : rule.spec;
    const rescheduled = specKey(spec) !== specKey(record.spec);
    if (!rescheduled && rule.prompt === record.prompt && rule.name === record.name) return;
    this.host.recall(record.id);
    const due = spec.kind === "once" ? spec.at : computeNextFire(spec, now);
    const state: RuleState =
      rescheduled && record.state === "completed" && spec.kind === "once" && spec.at >= now
        ? "enabled"
        : record.state;
    this.host.store.save({
      ...record,
      spec,
      prompt: rule.prompt,
      name: rule.name,
      revision: record.revision + 1,
      nextFire: rescheduled ? due : record.nextFire,
      state,
    });
    this.host.announce(this.host.words.saved(spec, rule.prompt));
  }

  /**
   * The id a serving runbook serves under, found by that id or its name,
   * read afresh so a runbook just turned on is found; refused naming those
   * that serve.
   */
  serving(given: string): string {
    const serving = this.host.rules?.().serving ?? new Map<string, string>();
    const wanted = given.trim().toLowerCase();
    for (const [id, name] of serving)
      if (id === given.trim() || name.toLowerCase() === wanted) return id;
    const names = [...serving].map(([id, name]) => `${name} (${id})`).join(", ");
    throw new Error(
      // i18n-exempt: served to the first mate's schedule tools in English
      `No runbook "${given}" is on to tie this automation to. Runbooks that are on and may keep automations: ${names || "none"}.`,
    );
  }

  /** The name of the runbook a rule comes with, as the last keep read it. */
  name(record: Pick<ScheduleRecord, "runbook">): string | undefined {
    return record.runbook ? (this.names.get(record.runbook.id) ?? record.runbook.id) : undefined;
  }
}

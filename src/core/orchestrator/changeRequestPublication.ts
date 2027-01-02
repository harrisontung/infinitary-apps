import { existsSync } from "node:fs";
import type { OpenChangeInput } from "@shared/changePresentation";
import { forgeOf, hasChangeRequests } from "@shared/forge";
import { type RepoView, reviewGateOn } from "@shared/repos";
import { appTool } from "../axi/appToolWords";
import { BatchTurnDropped } from "../batches/turns";
import {
  AttachmentUploadError,
  allowanceResetOf,
  type Forge,
  type ForgeChange,
  ForgeError,
  ForgeWriteError,
  isSignInForgeFailure,
  PresentationAroundError,
  whichIs,
} from "../forge";
import { noteStep } from "../session/requestLimit";
import { currentChange } from "../storage/changeProjection";
import type { TaskRecord } from "../storage/taskRecords";
import { git, gitFailure } from "../workspace/git";
import type { ChangeChecks } from "./changeChecks";
import {
  type ChangeContext,
  type ChangeDeliveryOptions,
  changeWords,
  crewSignInText,
  numberLabel,
  reviewOf,
} from "./changeContext";
import { keepsNoDescription, sameDescription } from "./changePublicationWords";
import { asSentence, openLimitWords, refusedOpenWords } from "./openRefusalWords";

/**
 * The steps open_change names as it goes (`noteStep`), beside a media upload's and a batch
 * write's own, so a stall says where it is.
 */
// i18n-exempt: steps served to the crew
export const OPEN_STEPS = {
  contribution: "preparing the contribution",
  branch: "reading the branch",
  pull: "reading the pull request",
  confirming: "confirming the story",
  publishing: "publishing the story",
  opening: "opening or updating the pull request",
} as const;

export abstract class ChangeRequestPublication {
  protected readonly options: ChangeDeliveryOptions;

  constructor(
    protected readonly context: ChangeContext,
    protected readonly checks: ChangeChecks,
  ) {
    this.options = context.options;
  }

  /**
   * Whether the project's merges need a review: its record, or else its
   * host's rules for the branch the change merges into, which the project
   * then keeps. A read that fails opens the pull request ready, as before.
   */
  protected async reviewGated(
    record: TaskRecord,
    repo: RepoView | undefined,
    forge: Forge,
    base: string | undefined,
  ): Promise<boolean> {
    if (!repo || repo.kind === "personal") return false;
    const kept = this.options.repos.get(repo.id)?.reviewGate;
    if (kept) return kept.state === "on";
    if (!forge.reviewRequired) return false;
    try {
      const branch = base?.trim() || (await this.context.workBranch(repo, forge, record));
      if (!branch || !(await forge.reviewRequired(branch))) return false;
    } catch (caught) {
      if (isSignInForgeFailure(caught)) throw caught;
      return false;
    }
    // The project as it stands once the reads answered: a switch the person
    // set while they ran wins over the rules.
    return reviewGateOn(
      this.options.repos.recordReviewGate(repo.id, {
        at: this.context.now(),
        from: "rules",
        ...(record.key ? { task: record.key } : {}),
      }),
    );
  }

  /**
   * Where a call that names no base measures its commits from, once a pull request is open for
   * the branch (#1176): that pull request's own base, as its merge measures it, and the call
   * writes to that pull request. The host is asked for the one the task names (`namedRequest`)
   * and may hold others from the same branch (#354), so where it answers another while a named
   * one is still open, the call stops rather than measure or write the wrong one. With none
   * open, the branch work goes into decides.
   */
  protected async openRequestBase(
    record: TaskRecord,
    forge: Forge,
    branch: string,
    open: ForgeChange | null,
  ): Promise<{ base?: string } | { said: string }> {
    if (!open) return {};
    const answered = { ...(open.base ? { base: open.base } : {}) };
    const current = currentChange(record.delivery, record.branch);
    const ledger = this.options.tasks.delivery.changePresentation(record.id, branch);
    const named = new Set(
      [
        current.branch === branch ? current.number : undefined,
        ledger?.published?.number,
        ledger?.reconciled?.number,
      ].filter((number) => number !== undefined),
    );
    if (open.number === undefined || named.size === 0 || named.has(open.number) || !forge.pull)
      return answered;
    for (const number of named) {
      const pull = await forge.pull(number);
      if (pull.state === "open" && !pull.merged && (pull.branch ?? branch) === branch)
        // i18n-exempt: a tool refusal served to the crewmate
        return {
          said: `${branch} has more than one open request: ${forge.place ?? "the project's host"} answered ${numberLabel(forge, open.number)} onto ${open.base ?? "its base"}, and this task's ${numberLabel(forge, number)} onto ${pull.base} is still open. Nothing was published: with no base named, the call measures and writes to the request the host answers. Close the one that is not this change's where the project lives, then call again.`,
        };
    }
    return answered;
  }

  /**
   * open_change in another project the app manages (INF-2510): the crewmate
   * pushed a branch to where that project lives. The host reads the branch
   * into that project's folder, verifies its history there, and opens the
   * change with the crewmate's description through that project's host. The
   * change becomes the task's current one, so check_change and the merge
   * read and act on it there. It carries no saved story: prepare_change
   * prepares the task's own project's.
   */
  protected async openElsewhere(
    record: TaskRecord,
    repo: RepoView,
    input: OpenChangeInput,
  ): Promise<string> {
    const forge = this.options.forgeFor(repo, repo.path);
    if (!hasChangeRequests(forge.kind))
      return `Cannot open the change in ${repo.name}: ${forge.place ?? "where it lives"} has no pull requests, so the app opens no change there for another project's task.`;
    const branch = input.branch?.trim();
    if (!branch)
      return `Name the branch you pushed to ${repo.name} with branch: a change in another project opens from its own pushed branch.`;
    if (branch === record.branch)
      return `Cannot open the change in ${repo.name} from ${branch}: that name is this task's own branch. Push the work there under another branch name, then name it with branch.`;
    if (
      input.presentation !== undefined ||
      input.around !== undefined ||
      input.recovery !== undefined
    )
      return "A change in another project carries no saved story: pass body as its description, without presentation, around or recovery.";
    if (!existsSync(repo.path)) return `${repo.name}'s folder is gone; cannot open a change there.`;
    try {
      await this.validateElsewhere(record.id, repo, branch, forge);
      const base = input.base?.trim() || undefined;
      const current = currentChange(record.delivery, record.branch);
      noteStep(OPEN_STEPS.pull);
      const existing = await forge.changeFor(
        branch,
        base
          ? { base }
          : current.branch === branch && current.number !== undefined
            ? { number: current.number }
            : undefined,
      );
      let change: ForgeChange;
      let described = "";
      noteStep(OPEN_STEPS.opening);
      if (existing) {
        ({ change, said: described } = await this.redescribe(forge, branch, existing, input));
      } else {
        if (input.body === undefined) return "The pull request description is missing.";
        change = await forge.openChange({
          branch,
          title: input.title,
          body: input.body,
          base: base ?? (await this.context.workBranch(repo, forge)),
        });
      }
      await this.selectOpened(record, forge, change, input.base, repo);
      this.checks.noteChange(record.id, { change, forge });
      const next = `Read its checks with ${appTool("check_change")}; they are read there, and the merge goes there. Show its outcome on the merge card after they pass.`;
      const said = described ? ` ${described}` : "";
      return existing
        ? `A pull request for ${branch} in ${repo.name} is already open: ${changeWords(forge, change)}.${said} ${next}`
        : `Opened ${changeWords(forge, change)} in ${repo.name} for ${branch}.${said} ${next}`;
    } catch (caught) {
      return this.openFailure(record, forge, repo, caught);
    }
  }

  /**
   * Reads a branch pushed to another managed project into that project's
   * folder, beside its default branch, then verifies that their histories
   * have a common base (INF-2510). Its private ref leaves the person's branches as
   * they were.
   */
  private async validateElsewhere(
    taskId: string,
    repo: { path: string; workingBranch?: string | null },
    branch: string,
    forge: Forge,
  ): Promise<void> {
    const dir = repo.path;
    if (this.options.validateRange) {
      await this.options.validateRange(dir, branch, forge, branch);
      return;
    }
    const name = await this.context.workBranch(repo, forge);
    const head = `refs/infinitary/opened/${taskId}`;
    try {
      await git(
        dir,
        [
          "fetch",
          "--quiet",
          "--no-tags",
          "origin",
          `+refs/heads/${name}:refs/remotes/origin/${name}`,
          `+refs/heads/${branch}:${head}`,
        ],
        { env: { GIT_TERMINAL_PROMPT: "0" } },
      );
    } catch (caught) {
      throw new ForgeError(
        "refused",
        `could not read ${branch} there (${gitFailure(caught)})`,
        true,
      );
    }
    await git(dir, ["merge-base", head, `refs/remotes/origin/${name}`]);
  }

  /** What open_change says when the host or the checks refused the change, in either project. */
  protected openFailure(
    record: TaskRecord,
    forge: Forge,
    repo: RepoView | undefined,
    caught: unknown,
  ): string {
    const message = caught instanceof Error ? caught.message : String(caught);
    if (isSignInForgeFailure(caught)) {
      return crewSignInText(this.context.signInFact(forge, repo?.id ?? record.repoId));
    }
    // An evidence upload says what stopped it; the branch is already pushed (INF-290 F4).
    // A permission refusal keeps the write-access note and blocker words below (INF-290 G1).
    if (caught instanceof AttachmentUploadError && caught.failure !== "permission") return message;
    // INF-497: nothing was sent, or what the host shows; the words carry the current text.
    if (caught instanceof PresentationAroundError) return message;
    // A batch's write dropped unrun says what was not recorded and to send it again; no pull
    // request was refused.
    if (caught instanceof BatchTurnDropped) return message;
    const place = forge.place ?? "the project's host";
    const facts = caught instanceof ForgeWriteError ? caught.facts : undefined;
    // Ahead of the 403 words: a sign-in held at a limit needs no write access to contribute.
    const limited = openLimitWords(place, message, facts);
    if (limited) return limited;
    // A rate limit refusal is a wait the host named, not missing write access.
    if (
      caught instanceof ForgeError &&
      caught.failure === "permission" &&
      allowanceResetOf(caught) === undefined
    ) {
      this.options.onNote?.(
        `${place} did not allow the change on ${repo?.name ?? record.title} - ask its owner for write access.`,
        record.id,
      );
      return `${place} did not allow opening the change: ${asSentence(message)} Report this as a blocker: the captain needs write access to the project there.`;
    }
    if (caught instanceof ForgeError && caught.failure === "refused") {
      return refusedOpenWords(place, message, facts);
    }
    return `Could not open the pull request: ${message}`;
  }

  /**
   * An open change whose description is the crewmate's own words, not a
   * saved story (INF-291): a body replaces it whole through the forge's
   * conditional write, and the answer says what the host shows when read
   * back, never only that the change exists. A refused or uncertain write,
   * or a read-back that differs, is said as such; nothing is sent again.
   */
  protected async redescribe(
    forge: Forge,
    branch: string,
    existing: ForgeChange,
    input: OpenChangeInput,
  ): Promise<{ change: ForgeChange; said: string }> {
    const { body } = input;
    // A title is never renamed here; say so rather than drop it quietly.
    const titled =
      existing.title !== undefined && existing.title !== input.title
        ? ` Its title stays "${existing.title}".`
        : "";
    const place = forge.place ?? "the project's host";
    const readBack = `Read it with ${appTool("github_read")} before calling ${appTool("open_change")} again.`;
    if (!hasChangeRequests(forge.kind))
      return { change: existing, said: body === undefined ? "" : keepsNoDescription(forge) };
    if (body === undefined)
      return {
        change: existing,
        said: `Its description is unchanged; pass body to replace it.${titled}`,
      };
    if (sameDescription(existing.body, body))
      return {
        change: existing,
        said: `${place} already shows this description; nothing was sent.${titled}`,
      };
    if (!forge.updateChangeBody)
      return {
        change: existing,
        said: `Its description was not replaced: ${place} offers no way to replace it here.`,
      };
    try {
      await forge.updateChangeBody(existing, body);
    } catch (caught) {
      // A missing sign-in or write access keeps the blocker words open_change already gives.
      const denied =
        isSignInForgeFailure(caught) ||
        (caught instanceof ForgeError && caught.failure === "permission");
      if (!(caught instanceof ForgeWriteError) || denied) throw caught;
      return {
        change: existing,
        said:
          caught.outcome === "failed"
            ? `Its description was not replaced: ${caught.message}`
            : `Its description may or may not have been replaced: ${caught.message} ${readBack}`,
      };
    }
    let read: ForgeChange | null;
    try {
      read = await forge.changeFor(branch, whichIs(existing));
    } catch (caught) {
      if (isSignInForgeFailure(caught)) throw caught;
      const why = caught instanceof Error ? caught.message : String(caught);
      return {
        change: existing,
        said: `Sent the new description, but could not read it back: ${why}. ${readBack}`,
      };
    }
    if (read && read.number === existing.number && sameDescription(read.body, body))
      return {
        change: read,
        said: `Replaced its description: ${place} now shows the ${body.length}-character body you passed, at version ${read.headSha.slice(0, 7)}.${titled}`,
      };
    return {
      change: read ?? existing,
      said: `Sent the new description, but ${place} shows different words; someone may have edited it at the same time. ${readBack}`,
    };
  }

  /**
   * open_change names the project the change opens on (INF-1873): the
   * task's own or any other project the app manages (INF-2510), by its
   * name, id, owner/name or origin where it lives. A name the app does not
   * manage is refused in words that list the ones it does.
   */
  protected projectNamed(
    record: TaskRecord,
    repository: string,
  ): { repo: RepoView; own: boolean } | { said: string } {
    const asked = repository.trim().toLowerCase();
    const namesOf = (repo: RepoView) => {
      const origin = forgeOf(repo.origin);
      const full = origin.owner && origin.name ? `${origin.owner}/${origin.name}` : undefined;
      return [repo.id, repo.name, full, repo.origin]
        .filter((name): name is string => Boolean(name))
        .map((name) => name.toLowerCase());
    };
    const repos = this.options.repos.list();
    const own = record.repoId ? repos.find((repo) => repo.id === record.repoId) : undefined;
    if (own && namesOf(own).includes(asked)) return { repo: own, own: true };
    const matches = repos.filter((repo) => repo.id !== own?.id && namesOf(repo).includes(asked));
    if (matches.length === 1) return { repo: matches[0] as RepoView, own: false };
    const managed = repos.map((repo) => repo.name).join(", ");
    if (matches.length > 1)
      return {
        said: `Cannot open the change on "${repository}": more than one project the app manages answers to that name (${matches.map((repo) => repo.name).join(", ")}). Name it by owner/name or its origin.`,
      };
    return {
      said: `Cannot open the change on "${repository}": a change opens only in a project the app manages${managed ? ` (${managed})` : ""}. Name one of them, or leave repository out for this task's own.`,
    };
  }

  /**
   * A change open_change opened from an existing branch (INF-2184) becomes
   * the task's current change, selected the way a named pull request is,
   * by a review that says the task opened it (`MergeReview.opened`).
   * A host with no pull requests keeps no selection: its branch is read by
   * name. One opened in another managed project names that project
   * (INF-2510).
   */
  protected async selectOpened(
    record: TaskRecord,
    forge: Forge,
    change: ForgeChange,
    asked: string | undefined,
    elsewhere?: RepoView,
  ): Promise<void> {
    const repo = elsewhere ?? (record.repoId ? this.options.repos.get(record.repoId) : undefined);
    const origin = forgeOf(repo?.origin);
    if (
      change.number === undefined ||
      !hasChangeRequests(forge.kind) ||
      !origin.host ||
      !origin.owner ||
      !origin.name
    )
      return;
    const base = change.base ?? asked ?? (await this.context.workBranch(repo, forge, record));
    this.context.select(
      this.options.tasks.get(record.id) ?? record,
      reviewOf(
        forge,
        { host: origin.host, owner: origin.owner, name: origin.name },
        { ...change, number: change.number, base },
        this.context.now(),
        { opened: true, ...(elsewhere ? { repoId: elsewhere.id } : {}) },
      ),
    );
  }
}

import { copyFileSync, type Dirent, existsSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { access, readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { MachineLoginOutcome } from "@shared/accounts";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { worktreesDirOf } from "@shared/work";
import { placedTaskIdSchema } from "@shared/workIdentity";
import { CLAUDE_FOLDER_FILE, MADE_LOGIN_FILE } from "../claude/claudeAuth";
import { HOME_ADDRESSES_FILE, JoinedHome } from "../devices/joinedHome";
import { DISPLAY_KEY_FILE, isDisplayKeyPart } from "../displayKey";
import { endEveryContainer } from "../environments/computerEnvironments";
import { containerOwner, ENVIRONMENTS_DIR, KEPT_FILE } from "../environments/environmentFolders";
import {
  type StayingContainer,
  stayingIn,
  type TaskEnvironmentsOptions,
} from "../environments/taskEnvironments";
import { folderEntries, holdsNoFiles, isFindersNote } from "../files/holdsNoFiles";
import { refuseMounts } from "../folderMounts";
import { HOME_ARRIVING_DIR } from "../homeMove/arriving";
import { RECEIVER_SETTINGS_FILE } from "../paths";
import { removeUnlocking } from "../removePastRefusals";
import { workSecretRunsDir, workSecretRunsLeft } from "../secrets/runFolder";
import { STANDBY_DIR } from "../standby/keeper";
import { KEPT_INDEX_DIR } from "../tasks/leftBehind";
import { CLONE_SETTINGS_FOLDER } from "../workspace/cloneSettings";
import { COPY_NOTES_DIR, copyNoteName } from "../workspace/copyNote";
import { spareCloneFile, taskCloneAt, taskCloneFile } from "../workspace/taskCloneFile";
import { holdsUnmergedWork } from "../workspace/unmergedWork";
import {
  type BackgroundContext,
  forgetInstalled,
  readInstalled,
  serviceFiles,
  stopInBackground,
} from "./background";
import { HomeRoute, ROUTE_FILE } from "./route";
import { isTaskFolder, recordsOpenTask, removeTaskFolder } from "./taskFolders";
import { cancelTrialForRemoval, packageRoutePath, trialPathOf } from "./updateTrial";
import { isWindowsCopy, removeCopyAfterExit, sweepWindowsCopies } from "./windowsCopy";
import { WorkingCopies } from "./workingCopies";

/**
 * What a computer that runs work takes away once its home removed it
 * (docs/helper.md, "Removed"): everything Firstmate set up for that home -
 * its own sign-ins, its clones and working copies, the conversations held
 * here, the copy of Firstmate a command fetched, and the background agent -
 * and nothing the person put here. The agent and the fetched copy are only
 * what `installed.json` names; everything else is the data folder's own.
 *
 * A home brings a computer's unmerged work home before it removes one that
 * is in reach, so nothing is left to lose. A home that removed it while it
 * was out of reach could not: a working copy that still holds edits or
 * commits that never merged stays, with the clone it belongs to, and the
 * answer names where. So does one whose history cannot be read, and the
 * whole working-copies folder when it cannot be listed. A task's commits
 * that never merged keep their clone with no copy of the task's there too.
 *
 * The folder of working copies and the folder of tasks are looked through
 * entry by entry, since a person can keep something of their own in either.
 * What Firstmate cannot tell it made stays, unless it is a folder with no
 * files in it, and the answer names it (`left`). It does not hold back the
 * end of the removal, but the clones stay, and are named (`needed`), while a
 * folder left there is a worktree of one.
 *
 * Nothing it cannot delete stops the rest: each piece goes on its own, and a
 * folder a build left read-only is made writable to its owner first. What
 * still stays is kept on the left note (`JoinedHome.setUnfinished`), and the
 * agent and the copy it starts stay with it, so the agent's next run finishes
 * the removal (`finishRemoval`, `./run.ts`).
 *
 * The Claude logins Firstmate made here from codes the captain pasted are
 * part of what it set up: each Claude account's own folder, and the
 * terminal's login one made before accounts had folders here, are signed
 * out with the vendor's own client, and a login that was here before
 * Firstmate stays. That client keeps the logins in this user's login
 * session, so only the work's own run, which the service manager starts
 * there, signs them out (`signOutClaude`). A removal begun outside it - a
 * command over Remote Login, or a join that leaves a home - keeps the
 * accounts' records in a folder at the data folder's root
 * (`LEFT_CLAUDE_ACCOUNTS`) for the run: until then the removal has not
 * finished, and the agent stays to finish it.
 *
 * The containers its tasks ran in go first, so that each working copy is
 * judged with all that its container held in it, and while the folder still
 * says which app they are of. One goes only once its work is in that working
 * copy. One with a file or a repository that cannot come out stays, stopped,
 * as an unmerged working copy does, and the answer names it (`containers`);
 * the next removal asks it again. A container app that does not answer, or one
 * whose work could not be read, leaves the removal unfinished. Once a person
 * worked in the working copy a container stays with, no later try reads that
 * container, which would replace what they did. Either way the record that
 * names the container stays with its working copy and what that is a clone of,
 * since a later try destroys one that nothing names, unread. So while those
 * records cannot be listed no container ends, and they stay with every working
 * copy and clone for the next try.
 *
 * What stays in the folder while a removal has not finished, or while
 * unmerged work is kept: the note of which home removed it (`left.json`,
 * which `status` says then). Once nothing is kept and the removal has
 * finished, that note goes too, with the route, the logs and what Electron
 * itself wrote here. A file the person put in the folder stays.
 */

/**
 * The record of a Claude login Firstmate made here, which a removal before
 * accounts had folders here kept past its account's folder for the work's
 * run (`MADE_LOGIN_FILE`). A removal now keeps `LEFT_CLAUDE_ACCOUNTS`; one of
 * these an earlier version left joins it.
 */
export const LEFT_CLAUDE_LOGIN = "claude-login.json";

/**
 * The Claude accounts' records a removal kept past their vault for the
 * work's run to sign out: one folder per account, shaped as its vault
 * directory (`MADE_LOGIN_FILE`, `CLAUDE_FOLDER_FILE`).
 */
export const LEFT_CLAUDE_ACCOUNTS = "claude-accounts";

/**
 * Folders that hold sign-ins, conversations, the pieces of work in flight,
 * the tasks' command keys, the home's personal instructions and skills, a
 * moving first mate's files and a kept copy of the record, both of which can
 * hold a copy of its home's key.
 */
const ALWAYS = [
  "accounts",
  "forges",
  "pi-agent",
  "pi-base",
  // A closed task's working files kept apart; no home sends their removal order after this one lets go.
  "kept-files",
  "bundles",
  "artifacts",
  "worktree-pool",
  "worktree-seeds",
  "worktree-trash",
  "task-channel",
  // The branches the home named for each task, which only this computer's git endpoint reads.
  "task-branches",
  HOME_ARRIVING_DIR,
  "personal",
  STANDBY_DIR,
] as const;

/** Folders a kept working copy needs, or one left that is a worktree of a clone in them. */
const CLONES = ["repos", "default-workspace"] as const;

/**
 * What a finished removal also takes, beside the route the home's SSH
 * connection published: the logs, the `logs/` folder's records, Electron's own files, the
 * display's key with any part file a start left beside it (`isDisplayKeyPart`), what a push into a
 * folder is received with, with any draft of it (`receiverSettings`), and the
 * `launch-fact.json` protocol 9.0 kept, which nothing reads now. None of it
 * is the person's.
 */
const LEFTOVERS = [
  "work.log",
  "service.log",
  "logs",
  "chromium",
  DISPLAY_KEY_FILE,
  RECEIVER_SETTINGS_FILE,
  "launch-fact.json",
] as const;

export type CleanUpOptions = {
  dataDir: string;
  /** Where the scripts that bring a container's work out are (`shippedIn`). */
  resourcesDir: string;
  /** Where the agent was set up; null leaves launchd alone, as a test that set none up does. */
  background: BackgroundContext | null;
  /**
   * Signs out the Claude logins Firstmate made for one account here, as its
   * vault directory's records name them (`ClaudeAuthBackend.logout`). Only
   * the work's own run passes it; without it the sign-out is left for that
   * run.
   */
  signOutClaude?: (accountDir: string) => Promise<MachineLoginOutcome>;
  /** A stand-in for the container apps of this computer, for a test. */
  hostOf?: TaskEnvironmentsOptions["hostOf"];
};

/** A container that stays with work only it may hold, and the working copy that stays with it, unless that is `gone`. */
export type KeptContainer = Omit<StayingContainer, "taskId"> & { folder: string; gone?: true };

/**
 * What a removal left: `kept` the working copies and clones kept for their
 * unmerged work or unreadable history, or with their container, `unreadable`
 * those of unreadable history, `containers` the containers that stay, and
 * `unremoved` what it meant to remove and could not yet, which its next try
 * removes. `left` is what it cannot tell it made, which no try removes, and
 * `needed` the clones' folders that stay for a worktree among it. `claude`
 * is what became of the Claude logins Firstmate made here, `later` when the
 * work's run signs them out.
 */
export type CleanUpResult = {
  kept: string[];
  containers?: KeptContainer[];
  left?: string[];
  needed?: string[];
  unreadable?: string[];
  unremoved?: string[];
  claude?: MachineLoginOutcome | "later";
};

/** The containers a removal left here, by the records it kept with them, for `status` to name. */
export const containersKept = async (dataDir: string): Promise<KeptContainer[]> =>
  besideCopies(dataDir, await stayingIn(join(dataDir, "tasks"), containerOwner(dataDir)));

const besideCopies = (
  dataDir: string,
  staying: readonly StayingContainer[],
): Promise<KeptContainer[]> =>
  Promise.all(
    staying.map(async ({ taskId, ...one }) => {
      const folder = join(worktreesDirOf(dataDir), taskId);
      return { ...one, folder, ...((await isThere(folder)) ? {} : { gone: true as const }) };
    }),
  );

/** Removes what Firstmate set up here; keeps unmerged work and copies it cannot safely inspect. */
export async function cleanUp(options: CleanUpOptions): Promise<CleanUpResult> {
  const { dataDir } = options;
  const joinedHome = new JoinedHome(dataDir, () => {});
  const trial = trialPathOf(dataDir);
  const finishLater = () => {
    const unremoved = [...new Set([...(joinedHome.unfinished() ?? []), trial])];
    joinedHome.setUnfinished(unremoved);
    return { kept: [], unremoved };
  };
  try {
    if (!cancelTrialForRemoval(dataDir)) return finishLater();
  } catch {
    return finishLater();
  }
  const copies = new WorkingCopies(dataDir);
  const kept: string[] = [];
  const unreadable: string[] = [];
  const unremoved: string[] = [];
  const remove = async (path: string) => {
    if ((await removeUnlocking(path)).length > 0) unremoved.push(path);
  };
  const { ended, staying } = await endEveryContainer({
    dataDir,
    resourcesDir: options.resourcesDir,
    log: (line) => console.warn(`[work] ${line}`),
    anew: true,
    hostOf: options.hostOf,
  });
  const contained = new Set(staying?.map(({ taskId }) => taskId));
  // What an earlier try found it could remove and could not: a copy it began
  // to delete reads as unreadable now, so it is never read again.
  const begun = new Set(joinedHome.unfinished() ?? []);
  const tasksDir = join(dataDir, "tasks");
  const left: string[] = [];
  /** The working copies and empty folders that go, and the notes beside them that go once no copy is kept. */
  const going: string[] = [];
  const beside: string[] = [];
  let clonesNeeded = false;
  let inCopies: Dirent[] = [];
  let unlisted = !staying;
  try {
    if (staying) inCopies = await entriesOf(copies.worktreesDir);
  } catch {
    unlisted = true;
  }
  if (unlisted) {
    // Nobody can tell what any copy in it holds: the folder stays whole, with every clone.
    kept.push(copies.worktreesDir);
    unreadable.push(copies.worktreesDir);
  }
  // Nobody can tell what a copy lacks of its container's work.
  for (const task of contained) kept.push(copies.dir(task));
  // Read before anything goes: the tasks' folders and the notes of the copies help tell whose each is.
  for (const entry of inCopies) {
    const path = join(copies.worktreesDir, entry.name);
    if (isFindersNote(entry.name) || contained.has(entry.name)) continue;
    if (begun.has(path)) going.push(path);
    else if (entry.name === CLONE_SETTINGS_FOLDER || isCloneNote(path)) beside.push(path);
    else if (entry.isDirectory() && isTaskName(entry.name)) {
      const place = await copyAt(copies, entry.name, join(tasksDir, entry.name));
      if (place === "left") left.push(path);
      else if (place === "goes") going.push(path);
      else {
        kept.push(path);
        if (place === "unreadable") unreadable.push(path);
      }
    } else if (entry.isDirectory() && holdsNoFiles(path)) going.push(path);
    else left.push(path);
  }
  for (const path of left) clonesNeeded ||= await copies.needsClones(path);
  // A task whose folder is gone, or another's, can still have commits in a clone.
  if (!unlisted) {
    try {
      const work = await copies.repositoriesWithWork(new Set(kept.map((p) => basename(p))), begun);
      kept.push(...work.held, ...work.unread);
      unreadable.push(...work.unread);
    } catch {
      kept.push(join(dataDir, "repos"));
      unreadable.push(join(dataDir, "repos"));
    }
  }
  // Before its account's folder goes with the rest.
  const claude = await claudeLogin(dataDir, options.signOutClaude);
  const environments = join(dataDir, ENVIRONMENTS_DIR);
  if (!ended) unremoved.push(environments);
  else if (contained.size === 0) await remove(environments);
  for (const folder of ALWAYS) await remove(join(dataDir, folder));
  for (const left of workSecretRunsLeft(dataDir, workSecretRunsDir(dataDir))) await remove(left);
  for (const path of going) await remove(path);
  if (kept.length === 0) {
    for (const path of beside) await remove(path);
    if (!clonesNeeded) for (const folder of CLONES) await remove(join(dataDir, folder));
  }
  await removeEmptied(copies.worktreesDir, remove);
  // While nobody can tell which containers stay, each record that names one stays too.
  const inTasks = staying && (await entriesOf(tasksDir).catch(() => null));
  if (!inTasks) unremoved.push(tasksDir);
  for (const entry of inTasks ?? []) {
    const path = join(tasksDir, entry.name);
    if (isFindersNote(entry.name)) continue;
    const stays = contained.has(entry.name);
    if (entry.name === KEPT_INDEX_DIR) await remove(path);
    else if (entry.isDirectory() && isTaskName(entry.name) && isTaskFolder(path)) {
      const refusals = await removeTaskFolder(path, stays ? KEPT_FILE : undefined);
      if (refusals.length > 0) unremoved.push(path);
    } else if (entry.isDirectory() && holdsNoFiles(path)) await remove(path);
    else if (!stays) left.push(path);
  }
  await removeEmptied(tasksDir, remove);
  // The notes stay for a copy kept and a folder left, and each note while nobody can list them:
  // the next removal tells by them whose each is, and what a container's work comes home to.
  const notes = join(dataDir, COPY_NOTES_DIR);
  const keptNotes = new Set(
    [...kept, ...left].flatMap((path) => [
      join(notes, copyNoteName(basename(path))),
      spareCloneFile(path),
    ]),
  );
  for (const note of unlisted ? [] : namesIn(notes).map((name) => join(notes, name)))
    if (!keptNotes.has(note)) await remove(note);
  await removeEmptied(notes, remove);
  // The route, the logs and Electron's files are Firstmate's too. A failure
  // to take one joins the unfinished list, so the next run tries again. The
  // route goes under its write lock (`HomeRoute.remove`): the home's SSH
  // connection may be renewing or withdrawing it from its own process, and
  // a write it began before the delete would bring it back.
  try {
    new HomeRoute(dataDir).remove();
  } catch {
    unremoved.push(join(dataDir, ROUTE_FILE));
  }
  const drafts = namesIn(dataDir).filter(
    (name) => isDisplayKeyPart(name) || name.startsWith(`${RECEIVER_SETTINGS_FILE}.`),
  );
  for (const name of [...LEFTOVERS, ...drafts]) await remove(join(dataDir, name));
  // The agent, and the copy it starts, go only once the rest is gone: until
  // then its next run is what finishes the removal. Its file goes first, in
  // one step, so one that stays still has the copy it starts.
  const finished = () => unremoved.length === 0 && !claude.left;
  const installed = readInstalled(dataDir);
  if (installed.service && finished())
    for (const file of serviceFiles(installed.service)) await remove(file);
  const background = options.background;
  const windowsCopies = background && "schtasks" in background ? background.copies : undefined;
  if (
    installed.app &&
    finished() &&
    windowsCopies &&
    background &&
    isWindowsCopy(windowsCopies, background.flavor, dataDir, installed.app)
  ) {
    // A Windows PC's own copies (docs/helper.md, "A Windows PC's own copy"):
    // every one this folder keeps goes; Windows keeps the files of the one a
    // program runs from, which goes once that program ended. Awaited: the
    // PowerShell that starts the waiting script is this run's child, and
    // ending the run's Task Scheduler entry below ends it before it started
    // the script outside the entry.
    sweepWindowsCopies(windowsCopies, background.flavor, dataDir, null);
    if (existsSync(dirname(installed.app))) await removeCopyAfterExit(windowsCopies, installed.app);
  } else if (installed.app && finished()) {
    await remove(installed.app);
    // What a kept AppImage saved to go back to its package goes with it.
    await remove(packageRoutePath(dataDir));
    try {
      if (readdirSync(dirname(installed.app)).length === 0) await remove(dirname(installed.app));
    } catch {
      // Gone already.
    }
  }
  joinedHome.setUnfinished(claude.left ? [...unremoved, claude.left] : unremoved);
  // With nothing kept and the removal finished, the note of which home goes
  // too: status then says this user has joined nothing. While work is kept,
  // or the removal has not finished, the note stays.
  if (finished() && kept.length === 0) {
    await remove(join(dataDir, "left.json"));
    await remove(join(dataDir, "home.json"));
    await remove(join(dataDir, HOME_ADDRESSES_FILE));
    if (!finished()) joinedHome.setUnfinished(unremoved);
  }
  const needed: string[] = [];
  if (clonesNeeded)
    for (const dir of CLONES.map((folder) => join(dataDir, folder)))
      if (await isThere(dir)) needed.push(dir);
  const containers = await besideCopies(dataDir, staying ?? []);
  const result = {
    kept,
    ...(containers.length > 0 ? { containers } : {}),
    ...(left.length > 0 ? { left } : {}),
    ...(clonesNeeded ? { needed } : {}),
    ...(unreadable.length > 0 ? { unreadable } : {}),
    ...(unremoved.length > 0 ? { unremoved } : {}),
    ...(claude.outcome ? { claude: claude.outcome } : {}),
  };
  if (!finished()) return result;
  forgetInstalled(dataDir);
  // Last: run from the agent itself, taking it away ends this process.
  if (installed.service && options.background)
    await stopInBackground(options.background, installed.service);
  return result;
}

async function isThere(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

/** What the folder holds; nothing when it is not there. One that cannot be listed throws. */
async function entriesOf(dir: string): Promise<Dirent[]> {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (caught) {
    if ((caught as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw caught;
  }
}

/** Removes one of the app's own folders once nothing is left in it. */
async function removeEmptied(dir: string, remove: (path: string) => Promise<void>): Promise<void> {
  if (holdsNoFiles(dir)) await remove(dir);
}

function isTaskName(name: string): boolean {
  return placedTaskIdSchema.safeParse(name).success;
}

/** Whether the file is the app's note of a task's own clone, which it keeps beside the folder. */
function isCloneNote(path: string): boolean {
  const copy = path.replace(/\.clone\.json$/, "");
  try {
    return (
      copy !== path && taskCloneFile(copy) === path && taskCloneAt(copy)?.taskId === basename(copy)
    );
  } catch {
    return false;
  }
}

/**
 * What becomes of the folder at a task's place among the working copies.
 * One that cannot be read is kept when it is the task's: nobody can tell it
 * holds nothing.
 */
async function copyAt(
  copies: WorkingCopies,
  task: string,
  record: string,
): Promise<"goes" | "kept" | "unreadable" | "left"> {
  const dir = copies.dir(task);
  try {
    await refuseMounts(dir);
    if (holdsNoFiles(dir)) return "goes";
    if (await copies.leftAt(task, recordsOpenTask(record))) return "left";
    const status = await copies.copyStatus(task);
    return status.present && holdsUnmergedWork(status) ? "kept" : "goes";
  } catch {
    return "unreadable";
  }
}

/**
 * The Claude logins Firstmate made here, each account's signed out with
 * `signOut`, or with none their records kept at the folder's root (`left`)
 * for the work's run. Nothing when this user never signed in to Claude here;
 * `kept` when every login was here before Firstmate.
 */
async function claudeLogin(
  dataDir: string,
  signOut: CleanUpOptions["signOutClaude"],
): Promise<{ outcome?: CleanUpResult["claude"]; left?: string }> {
  const left = join(dataDir, LEFT_CLAUDE_ACCOUNTS);
  const vault = join(dataDir, "accounts", CLAUDE_PROVIDER_ID);
  const ids = namesIn(vault);
  // Keyed by account: a removal tried before kept the same account's records.
  const accounts = leftClaudeAccounts(dataDir);
  for (const dir of ids.map((id) => join(vault, id)))
    if (holdsRecords(dir)) accounts.set(basename(dir), dir);
  if (accounts.size === 0) return ids.length > 0 ? { outcome: "kept" } : {};
  if (!signOut) {
    try {
      for (const [id, dir] of accounts) {
        if (dir === join(left, id)) continue;
        mkdirSync(join(left, id), { recursive: true, mode: 0o700 });
        for (const record of RECORDS)
          if (existsSync(join(dir, record)))
            copyFileSync(join(dir, record), join(left, id, record));
      }
      return { outcome: "later", left };
    } catch {
      // Not kept: they can only be signed out here.
    }
  }
  return { outcome: await signOutEach([...accounts.values()], dataDir, signOut) };
}

/**
 * Signs out the Claude logins a removal kept for this run (`LEFT_CLAUDE_ACCOUNTS`,
 * and an earlier version's `LEFT_CLAUDE_LOGIN`) and removes their records:
 * nothing when it kept none.
 */
export async function signOutLeftClaude(
  dataDir: string,
  signOut: (accountDir: string) => Promise<MachineLoginOutcome>,
): Promise<MachineLoginOutcome | undefined> {
  const accounts = leftClaudeAccounts(dataDir);
  if (accounts.size === 0) return undefined;
  return signOutEach([...accounts.values()], dataDir, signOut);
}

/** The accounts' records a removal kept, by account, with an earlier version's record among them. */
function leftClaudeAccounts(dataDir: string): Map<string, string> {
  const left = join(dataDir, LEFT_CLAUDE_ACCOUNTS);
  const earlier = join(dataDir, LEFT_CLAUDE_LOGIN);
  try {
    if (existsSync(earlier)) {
      mkdirSync(join(left, "earlier"), { recursive: true, mode: 0o700 });
      renameSync(earlier, join(left, "earlier", MADE_LOGIN_FILE));
    }
  } catch {
    // Kept where it is, for the next try.
  }
  const accounts = new Map<string, string>();
  for (const id of namesIn(left))
    if (holdsRecords(join(left, id))) accounts.set(id, join(left, id));
  return accounts;
}

/** One outcome for every account's sign-out: any not signed out says so, then any signed out. */
async function signOutEach(
  dirs: readonly string[],
  dataDir: string,
  signOut: CleanUpOptions["signOutClaude"],
): Promise<MachineLoginOutcome> {
  const outcomes: MachineLoginOutcome[] = [];
  for (const dir of dirs)
    outcomes.push(
      signOut
        ? await signOut(dir).catch((): MachineLoginOutcome => "not-signed-out")
        : "not-signed-out",
    );
  await removeUnlocking(join(dataDir, LEFT_CLAUDE_ACCOUNTS));
  return outcomes.includes("not-signed-out")
    ? "not-signed-out"
    : outcomes.includes("signed-out")
      ? "signed-out"
      : "kept";
}

function holdsRecords(dir: string): boolean {
  return RECORDS.some((record) => existsSync(join(dir, record)));
}

/** What a Claude account's vault directory records about the logins Firstmate made for it. */
const RECORDS = [MADE_LOGIN_FILE, CLAUDE_FOLDER_FILE] as const;

function namesIn(dir: string): string[] {
  return (folderEntries(dir) ?? []).map((entry) => entry.name);
}

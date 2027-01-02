import { join } from "node:path";
import type { Questions } from "../../../worker-environments/drivers/container/runtimes.ts";
import type { LoadLine } from "../placed/loadLine";
import { configureInsideCopies } from "../workspace/insideCopy";
import { containerOwner, ENVIRONMENTS_DIR, foldersIn } from "./environmentFolders";
import {
  type StayingContainer,
  TaskEnvironments,
  type TaskEnvironmentsOptions,
} from "./taskEnvironments";

/**
 * Destroys every container the app profile at `dataDir` made here, once
 * nothing of it runs: no task of its own closes them any more. One that holds
 * work nothing here can read stays, and is answered (`TaskEnvironments.endAll`),
 * as long as its task's folder in `tasks/` keeps the record that names it. While
 * those records cannot be listed, or nothing may be asked any more, none ends
 * and `staying` is null: nobody can say which stay. `ended` is false while a
 * runtime that did not answer, or failed at one, may still hold others. Its
 * questions are among `questions`, or end before it answers.
 */
export async function endEveryContainer(options: {
  dataDir: string;
  /** Where the scripts that bring a container's work out are (`shippedIn`). */
  resourcesDir: string;
  log: (line: string) => void;
  questions?: Questions;
  /** `TaskEnvironments.endAll`'s, for an end a person asked for, and not one each start tries. */
  anew?: boolean;
  hostOf?: TaskEnvironmentsOptions["hostOf"] | undefined;
}): Promise<{ ended: boolean; staying: StayingContainer[] | null }> {
  const { dataDir, resourcesDir, questions, anew, hostOf, log } = options;
  let tasks: string[];
  try {
    if ((await foldersIn(join(dataDir, ENVIRONMENTS_DIR))).length === 0)
      return { ended: true, staying: [] };
    tasks = await foldersIn(join(dataDir, "tasks"));
  } catch (error) {
    // i18n-exempt: a log line
    log(`its containers stay, as what names them was not listed: ${String(error)}`);
    return { ended: false, staying: null };
  }
  if (questions?.ended) return { ended: false, staying: null };
  const environments = profileEnvironments({
    dataDir,
    resourcesDir,
    log,
    ...(questions ? { questions } : {}),
    ...(hostOf ? { hostOf } : {}),
    folderOf: (taskId) => join(dataDir, "tasks", taskId),
    runsInside: () => true,
  });
  return environments
    .endAll(tasks, anew)
    .finally(() => (questions ? undefined : environments.dispose()));
}

/**
 * This computer's task containers, on the home and on every computer that
 * runs work alike. `dataDir` is the app profile's own, whose hash marks each
 * container it makes, so two profiles on one computer keep apart. The work of
 * a task whose copy is inside one is then found there wherever it is read.
 */
export function computerEnvironments(options: ProfileEnvironments): TaskEnvironments {
  const environments = profileEnvironments(options);
  configureInsideCopies((taskId) => environments.copyInside(taskId));
  return environments;
}

type ProfileEnvironments = {
  dataDir: string;
  /** The folder the app's `worker-environments` scripts ship in (`shippedIn`, electron-builder.yml). */
  resourcesDir: string;
  folderOf: TaskEnvironmentsOptions["folderOf"];
  runsInside: TaskEnvironmentsOptions["runsInside"];
  load?: LoadLine;
  /** Takes a resource reading here, which the line then hears (`ResourceSampler.readAgain`). */
  sample?: () => Promise<unknown>;
  log: (line: string) => void;
  copyInside?: boolean | undefined;
  questions?: Questions;
  hostOf?: TaskEnvironmentsOptions["hostOf"];
  /** On the first mate's computer alone (`cloudSandboxes`). */
  cloud?: TaskEnvironmentsOptions["cloud"];
};

function profileEnvironments(options: ProfileEnvironments): TaskEnvironments {
  const { dataDir, resourcesDir, folderOf, runsInside, load, sample, log } = options;
  const { copyInside, questions, hostOf, cloud } = options;
  return new TaskEnvironments({
    stateDir: join(dataDir, ENVIRONMENTS_DIR),
    scriptsDir: join(resourcesDir, "worker-environments"),
    owner: containerOwner(dataDir),
    folderOf,
    runsInside,
    ...(load ? { load: (taskId: string) => load.forTask(taskId) } : {}),
    // A reading someone else asked for serves the line too, so none is taken beside it.
    ...(load && sample
      ? {
          reading: () => {
            // i18n-exempt: a log line
            if (load.unread)
              sample().catch((error: unknown) => log(`no resource reading: ${String(error)}`));
          },
        }
      : {}),
    log,
    ...(copyInside ? { copyInside } : {}),
    ...(questions ? { questions } : {}),
    ...(hostOf ? { hostOf } : {}),
    ...(cloud ? { cloud } : {}),
  });
}

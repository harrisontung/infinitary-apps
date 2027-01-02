import { execFileSync } from "node:child_process";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { writeLoginShellStub } from "../../src/core/loginShellStub";
import { SAVED_ANSWER } from "../../src/core/orchestrator/savedAsks";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { scratchDir } from "../helpers/scratchDirs";
import { type LaunchedApp, launchApp } from "./launch";
import { seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { latestServedTurn } from "./providerRequest";
import { nowRow } from "./rails";
import { readSavedData } from "./savedData";
import {
  SAVED_CLOSE_MARKER,
  SAVED_MERGE_MARKER,
  SAVED_REPLACE_MARKER,
  SAVED_REVIEW_MARKER,
  savedAsks,
} from "./scenarios/savedAsks";
import { pressKey } from "./windowKeys";

/**
 * The captain's words: "you took some really long turns. were there some
 * blocking operations? we should try to make all operations for first mate
 * non-blocking to avoid stuck like that". The first mate's turn ends while
 * the project's Git still waits, the row says what is being done and since
 * when, and the work goes on behind it, also in the next run of the app
 * (docs/firstmate-runaway-hardening.md, "A command that saves first").
 *
 * The Git is real. A script in front of it holds back every call about this
 * project while a file is there, as a busy disk or a lock would.
 */

// The app's own git is the Mac's; `INFINITARY_SYSTEM_GIT` has it run the one in front.
const realGit = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();

function ledger() {
  const userDataDir = scratchDir("infinitary-saved-asks-");
  const project = join(userDataDir, "ledger");
  const git = (dir: string, ...args: string[]) =>
    execFileSync(realGit, ["-C", dir, ...args], { stdio: "pipe", encoding: "utf8" }).trim();
  execFileSync(realGit, ["init", "--initial-branch=main", project], { stdio: "pipe" });
  git(project, "config", "user.name", "Test");
  git(project, "config", "user.email", "test@localhost");
  git(project, "commit", "--allow-empty", "-m", "init");

  const bin = scratchDir("infinitary-slow-git-");
  const held = join(bin, "held");
  // e2e-fixture: input -- A Git that waits while the journey holds it back, in front of the real one.
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\ncase "$PWD $*" in *'${project}'*) while [ -e '${held}' ]; do sleep 0.1; done ;; esac\nexec '${realGit}' "$@"\n`,
  );
  chmodSync(join(bin, "git"), 0o755);

  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: "repo-ledger",
    path: project,
    name: "ledger",
    setupKind: "init",
    delivery: "local-only",
    autonomy: true,
    addedAt: 1,
  });
  const tasks = new TaskService({ db, strict: true });
  /** A started task with a real working copy, and a commit on its branch when it has one. */
  const started = (id: string, title: string, commit: boolean) => {
    const worktreeDir = join(project, ".worktrees", id);
    git(project, "worktree", "add", "-b", `inf/${id}`, worktreeDir);
    if (commit) {
      // e2e-fixture: input -- The project file the task's crewmate committed.
      writeFileSync(join(worktreeDir, `${id}.txt`), `${title}\n`);
      git(worktreeDir, "add", ".");
      git(worktreeDir, "commit", "-m", `feat: ${id}`);
    }
    seedTask(tasks, {
      id,
      title,
      status: "idle",
      outcome: `${title}: done.`,
      repoId: "repo-ledger",
      repoDir: project,
      worktreeDir,
      branch: `inf/${id}`,
    });
  };
  return {
    userDataDir,
    started,
    /** The commits on the project's main branch, newest first, by title. */
    onMain: () => git(project, "log", "--format=%s", "main").split("\n"),
    seeded: () => db.close(),
    hold: () => writeFileSync(held, ""),
    letGo: () => rmSync(held, { force: true }),
    launch: () =>
      launchApp({
        userDataDir,
        withMockProvider: true,
        scenarios: [savedAsks],
        env: {
          INFINITARY_SYSTEM_GIT: "1",
          // A Mac's login shell would put the system folders ahead of it again.
          SHELL: writeLoginShellStub(scratchDir("infinitary-login-shell-"), {}).shell,
          PATH: [bin, process.env.PATH ?? ""].join(delimiter),
        },
      }),
  };
}

const detail = (page: Page, id: string) =>
  page.evaluate((task) => window.infinitary.tasks.detail(task), id);

async function ask(page: Page, words: string): Promise<void> {
  await promptInput(page).fill(words);
  await pressKey(promptInput(page), "Enter");
}

/** What the first mate's commands answered it, and the messages that reached it, as its model read them. */
function heard(launched: LaunchedApp) {
  const turns = (launched.mockProvider?.requestBodies() ?? []).flatMap(
    (body) => latestServedTurn(body) ?? [],
  );
  return {
    answers: turns.flatMap((turn) => turn.toolResults),
    told: (words: string) =>
      turns.filter(
        (turn) =>
          turn.toolResults.length === 0 &&
          turn.segments.some((segment) => JSON.stringify(segment).includes(words)),
      ).length,
  };
}

const keyOf = async (page: Page, id: string): Promise<string> =>
  (await detail(page, id))?.key ?? id;

test("a close and a review answer while Git waits, show on the row, and are carried out once it answers", async () => {
  const at = ledger();
  at.started("export", "Add a CSV export", false);
  at.started("legend", "Keep the legend inside the chart", true);
  at.seeded();
  const launched = await at.launch();
  try {
    const { page } = launched;
    await expect(promptInput(page)).toBeEnabled({ timeout: 30_000 });
    const key = await keyOf(page, "export");
    at.hold();

    await ask(page, `${SAVED_CLOSE_MARKER}export`);
    await expect
      .poll(() => heard(launched).answers.filter((a) => a.includes(SAVED_ANSWER)))
      .toHaveLength(1);
    await expect(nowRow(page, key)).toContainText(/Closing\s+since /);
    expect(await detail(page, "export")).toMatchObject({ status: "active" });
    await page.screenshot({ path: test.info().outputPath("row-closing.png") });

    // The first mate is free: asked again meanwhile, it reads that the close is under way.
    await ask(page, `Once more, ${SAVED_CLOSE_MARKER}export`);
    await expect
      .poll(() =>
        heard(launched).answers.some(
          (a) => a.includes(`${key} is closing since`) && a.includes("Nothing new was saved"),
        ),
      )
      .toBe(true);

    await ask(page, `${SAVED_REVIEW_MARKER}legend`);
    await expect
      .poll(() => heard(launched).answers.filter((a) => a.includes(SAVED_ANSWER)))
      .toHaveLength(2);
    await ask(page, `Once more, ${SAVED_REVIEW_MARKER}legend`);
    await expect
      .poll(() => heard(launched).answers.filter((a) => a.includes("Nothing new was saved")))
      .toHaveLength(2);
    const reviews = async () =>
      (await page.evaluate(() => window.infinitary.tasks.board())).tasks.filter(
        (task) => task.parentId === "legend",
      );
    expect(await reviews()).toHaveLength(0);

    at.letGo();
    await expect
      .poll(() => detail(page, "export"), { timeout: 30_000 })
      .toMatchObject({ status: "done", closedReason: "finished" });
    await expect.poll(reviews, { timeout: 30_000 }).toHaveLength(1);
    // A plain success tells the first mate nothing.
    expect(heard(launched).told("The answer you were told to wait for")).toBe(0);
  } finally {
    at.letGo();
    await launched.close();
  }
});

test("a close only Git can refuse is told once, and the task keeps why", async () => {
  const at = ledger();
  at.started("legend", "Keep the legend inside the chart", true);
  at.seeded();
  const launched = await at.launch();
  try {
    const { page } = launched;
    await expect(promptInput(page)).toBeEnabled({ timeout: 30_000 });
    const key = await keyOf(page, "legend");
    at.hold();
    await ask(page, `${SAVED_CLOSE_MARKER}legend`);
    await expect
      .poll(() => heard(launched).answers.filter((a) => a.includes(SAVED_ANSWER)))
      .toHaveLength(1);
    await expect(nowRow(page, key)).toContainText(/Closing\s+since /);

    at.letGo();
    const told = () => heard(launched).told("The answer you were told to wait for");
    await expect.poll(told, { timeout: 30_000 }).toBe(1);
    await expect(nowRow(page, key)).not.toContainText(/Closing\s+since /);
    expect(await detail(page, "legend")).toMatchObject({ status: "active" });
    const notes = readSavedData(at.userDataDir, (db) =>
      (
        db
          .prepare("SELECT text FROM task_events WHERE task_id = 'legend' AND kind = 'note'")
          .all() as { text: string }[]
      ).map(({ text }) => text),
    );
    const why = notes.filter((text) => text.includes("holds work that is not merged"));
    expect(why).toHaveLength(1);
    expect(why[0]).toMatch(/^Not closed\. /);

    await ask(page, "Thanks, carry on.");
    await expect.poll(() => heard(launched).told("Thanks, carry on.")).toBeGreaterThan(0);
    expect(told()).toBe(1);
  } finally {
    at.letGo();
    await launched.close();
  }
});

test("a close still waiting when the app quits is carried out once by the next run", async () => {
  const at = ledger();
  at.started("export", "Add a CSV export", false);
  at.seeded();
  const first = await at.launch();
  try {
    await expect(promptInput(first.page)).toBeEnabled({ timeout: 30_000 });
    at.hold();
    await ask(first.page, `${SAVED_CLOSE_MARKER}export`);
    await expect
      .poll(() => heard(first).answers.filter((a) => a.includes(SAVED_ANSWER)))
      .toHaveLength(1);
    expect(await detail(first.page, "export")).toMatchObject({ status: "active" });
  } finally {
    await first.close();
    at.letGo();
  }
  const second = await at.launch();
  try {
    await expect
      .poll(() => detail(second.page, "export"), { timeout: 30_000 })
      .toMatchObject({ status: "done", closedReason: "finished" });
    const closes = readSavedData(
      at.userDataDir,
      (db) =>
        db
          .prepare(
            "SELECT text FROM task_events WHERE task_id = 'export' AND text LIKE 'finished: %'",
          )
          .all().length,
    );
    expect(closes).toBe(1);
    expect(heard(second).answers).toEqual([]);
    expect(heard(second).told("The answer you were told to wait for")).toBe(0);
  } finally {
    await second.close();
  }
});

test("a merge still waiting when the app quits is made once by the next run", async () => {
  const at = ledger();
  at.started("legend", "Keep the legend inside the chart", true);
  at.seeded();
  const first = await at.launch();
  try {
    await expect(promptInput(first.page)).toBeEnabled({ timeout: 30_000 });
    const key = await keyOf(first.page, "legend");
    at.hold();
    await ask(first.page, `${SAVED_MERGE_MARKER}legend`);
    await expect
      .poll(() => heard(first).answers.filter((a) => a.includes(SAVED_ANSWER)))
      .toHaveLength(1);
    await expect(nowRow(first.page, key)).toContainText(/Merging\s+since /);
    expect(await detail(first.page, "legend")).toMatchObject({ status: "active" });
  } finally {
    await first.close();
    at.letGo();
  }
  const before = at.onMain();
  for (let run = 0; run < 2; run += 1) {
    const next = await at.launch();
    try {
      await expect
        .poll(() => detail(next.page, "legend"), { timeout: 30_000 })
        .toMatchObject({ status: "done", closedReason: "landed" });
      expect(heard(next).told("The answer you were told to wait for")).toBe(0);
    } finally {
      await next.close();
    }
    // One commit more on main, in this run and in the one after it.
    expect(at.onMain()).toHaveLength(before.length + 1);
  }
});

test("another attempt answers at once, closes the one it replaces and is filed once", async () => {
  const at = ledger();
  at.started("legend", "Keep the legend inside the chart", true);
  at.seeded();
  const launched = await at.launch();
  try {
    const { page } = launched;
    await expect(promptInput(page)).toBeEnabled({ timeout: 30_000 });
    const old = await keyOf(page, "legend");
    at.hold();
    await ask(page, `${SAVED_REPLACE_MARKER}legend`);
    await expect
      .poll(() => heard(launched).answers.filter((a) => a.includes(SAVED_ANSWER)))
      .toHaveLength(1);
    at.letGo();
    await expect
      .poll(() => detail(page, "legend"), { timeout: 30_000 })
      .toMatchObject({ status: "dropped", closedReason: "superseded" });
    const attempts = (await page.evaluate(() => window.infinitary.tasks.board())).tasks.filter(
      (task) => task.id !== "legend" && task.title === "Keep the legend inside the chart",
    );
    expect(attempts).toHaveLength(1);
    const escalated = readSavedData(at.userDataDir, (db) =>
      db.prepare("SELECT task_id, text FROM task_events WHERE kind = 'escalated'").all(),
    ) as { task_id: string; text: string }[];
    expect(escalated).toHaveLength(2);
    expect(escalated.find((row) => row.task_id !== "legend")?.text).toContain(old);
    expect(heard(launched).told("The answer you were told to wait for")).toBe(0);
  } finally {
    at.letGo();
    await launched.close();
  }
});

import type { Core } from "@core/index";
import {
  keepPlanShown,
  planButtonsFor,
  planCritiqueOf,
  recordCritiqueRun,
  withPlanCritique,
} from "@core/orchestrator/planCritiques";
import { keepPlanSteps } from "@core/tasks/planSteps";
import { seedTask } from "@core/tasks/seedTask";
import { taskGroupPutOffByYou, taskGroupWaitingOnOthers } from "@shared/i18n/messages.generated";
import { taskPriorityLevelWords } from "@shared/taskPriority";
import { clearPhoneCards } from "./phoneCrewCards";

const ASK_WORDS = "Get everything ready for the regatta weekend";

/**
 * INF-7344's tasks-rest part: three started tasks in Working, one the crew can still move, one only someone outside
 * can move (a wait its crewmate declared outside) and one the captain put off until their word, through the same
 * report and card choice a crewmate and the captain make. Answers each task's id and the two sub-lines' words.
 *
 * INF-16976's plan, part 2: one message of the captain's started those three and a fourth, now done, which Your asks
 * lists under its words; the message's words are in no task's title or key.
 */
export async function seedRestingTasks(core: Core) {
  await clearPhoneCards(core);
  const tasks = core.services.tasks;
  const counted = seedTask(tasks, {
    id: "tasks-rest-counted",
    title: "Map the harbour lights",
    status: "idle",
  });
  const others = seedTask(tasks, {
    id: "tasks-rest-others",
    title: "Confirm the caterer's quote",
    status: "idle",
  });
  const you = seedTask(tasks, {
    id: "tasks-rest-you",
    title: "Choose the logo later",
    status: "idle",
  });
  // One task at each priority a person sees, so the rows draw the high, low and urgent marks between status and key.
  tasks.updateFields(counted.id, { priority: 1 }, "host");
  tasks.updateFields(others.id, { priority: 3 }, "host");
  tasks.updateFields(you.id, { priority: 0 }, "host");
  const done = seedTask(tasks, {
    id: "tasks-rest-done",
    title: "Measure the quay",
    status: "completed",
  });
  tasks.close(done.id, { status: "done", reason: "finished", actor: "host" });
  tasks.capture.openAsk({ id: "tasks-rest-ask", text: ASK_WORDS });
  for (const { id } of [counted, others, you, done])
    tasks.capture.attachAsk("tasks-rest-ask", id, "tool:spawn_crewmate", true);
  tasks.capture.closeAsk("tasks-rest-ask", "closed");
  tasks.turns.recordReport(others.id, {
    text: "Waiting for the caterer's quote.",
    summary: "Waiting for the caterer's quote.",
    declared: {
      workWait: {
        owner: "the caterer",
        end: "their quote arrives",
        observation: "The quote was asked for by email.",
        cheapestWay: "None; only the caterer can send it.",
        outside: true,
      },
    },
  });
  const supervisor = core.services.supervisor;
  const card = supervisor.cards.emitCrewmateCard(
    you.id,
    {
      id: "tasks-rest-logo",
      title: "Which logo should the harbour use?",
      body: "<p>Both fit the signs.</p>",
      actions: [
        { id: "first", label: "The first", default: true },
        { id: "later", label: "Not until I say", until: { kind: "word" } },
      ],
    },
    you.title,
  );
  supervisor.cards.closeOut({ kind: "crewmate", taskId: you.id }, "idle");
  supervisor.cardActions.act(card, "later");
  supervisor.cards.flushBroadcast();
  const board = await core.dispatch("inf:tasks:board", []);
  const postures = Object.fromEntries(
    board.tasks
      .filter((task) => task.id.startsWith("tasks-rest-"))
      .map((task) => [task.id, task.workPosture ?? null]),
  );
  return {
    counted: counted.id,
    others: others.id,
    you: you.id,
    done: done.id,
    ask: { id: "tasks-rest-ask", words: ASK_WORDS },
    words: {
      others: taskGroupWaitingOnOthers(),
      you: taskGroupPutOffByYou(),
      high: taskPriorityLevelWords("high"),
      low: taskPriorityLevelWords("low"),
      urgent: taskPriorityLevelWords("urgent"),
    },
    postures,
  };
}

/**
 * INF-20467's plan: a plan card away for its critique, which its task's row and record bring forward early (`show-card`,
 * `inf:cards:show`), raised and sent away through the records the captain's own Critique press writes.
 */
function seedAwayPlan(core: Core) {
  const { tasks, supervisor } = core.services;
  const task = seedTask(tasks, {
    id: "tasks-rest-plan",
    title: "Plan the buoy survey",
    status: "idle",
    shape: { kind: "plan", kind_source: "classifier:test", deliverable: "answer" },
  });
  const declared = {
    id: "tasks-rest-plan-card",
    title: "Survey the buoys in two passes",
    body: "<p>The outer channel first, then the harbour mouth.</p>",
    planParts: [
      {
        id: "buoy-survey",
        title: "Survey the outer channel's buoys",
        goal: "Every buoy in the outer channel has its light and position on record.",
        kind: "implement" as const,
        needs: [],
      },
    ],
  };
  const actions = planButtonsFor(tasks, task.id, declared);
  if (!actions) throw new Error("The seeded plan card is no plan");
  const card = supervisor.cards.emitCrewmateCard(
    task.id,
    withPlanCritique(tasks, task.id, undefined, declared, { ...declared, actions }),
    task.title,
  );
  keepPlanShown(tasks, task.id, card, declared);
  keepPlanSteps(tasks, task.id, supervisor.cards.get(card), declared);
  supervisor.cards.closeOut({ kind: "crewmate", taskId: task.id }, "idle");
  const version = planCritiqueOf(tasks.get(task.id))?.shown?.version;
  if (!version) throw new Error("The plan card must be ready before it goes for its critique");
  const now = Date.now();
  recordCritiqueRun(tasks, task.id, {
    cardId: card,
    version,
    state: "running",
    awayAt: now,
    at: now,
  });
  supervisor.cards.sendAwayForCritique(card);
  supervisor.cards.flushBroadcast();
  return { id: task.id, card, title: declared.title };
}

/** One control request of this part, or undefined for one it does not own. */
export async function tasksRestCommand(core: Core, command: string): Promise<unknown> {
  if (command === "tasks-rest-fixture") return await seedRestingTasks(core);
  return command === "tasks-rest-away-plan" ? seedAwayPlan(core) : undefined;
}

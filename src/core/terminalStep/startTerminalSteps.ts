import { deviceRunsWork, isPhone } from "@shared/devices";
import {
  TERMINAL_HOME_ID,
  TERMINAL_STEP_ENDED_ORDER,
  TERMINAL_STEP_ORDER,
  TERMINAL_STEP_START_ORDER,
  type TerminalStepOpened,
  terminalStepOrders,
} from "@shared/terminalStep";
import { listsChange } from "../connection/contractChanges";
import {
  STEP_TERMINAL_HERE,
  STEP_TERMINAL_OPENED,
  TERMINAL_STEP,
} from "../connection/terminalStepCompatibility";
import { askedInFrontOf } from "../devices/askedInFrontOf";
import type { DevicePairing } from "../devices/pairing";
import type { CrewSupervisor } from "../orchestrator/crewSupervisor";
import type { TypedWake } from "../orchestrator/wakes";
import type { WorkDevices } from "../placed/workDevices";
import { hostPlatform } from "../platform";
import type { StandIns } from "../standIns";
import type { TaskService } from "../tasks/taskService";
import { askUntilEnded } from "../terminals/askUntilEnded";
import type { TerminalRoutes } from "../terminals/terminalRoutes";
import { runInTerminal } from "./opener";
import { type TerminalStepComputer, TerminalSteps } from "./terminalSteps";

/** How long a computer whose link dropped during a start may take to say what became of it. */
const LOST_START_MS = 30_000;

/**
 * Run in Terminal on the home (docs/required-actions.md, "A step that runs
 * in your terminal"): the computers a step may name - the home and each
 * paired computer that runs work, never a phone - the click's gate and
 * start, the home's own opener and the order to a computer that runs work.
 */
export function startTerminalSteps({
  homeName,
  tasks,
  supervisor,
  devices,
  workDevices,
  standIns,
  terminals,
  tell,
}: {
  homeName: () => string;
  tasks: TaskService;
  supervisor: Pick<CrewSupervisor, "cards" | "hostOps">;
  devices: Pick<DevicePairing, "list">;
  workDevices: Pick<WorkDevices, "ask" | "version" | "inReach">;
  standIns: Pick<StandIns, "terminalOpener">;
  terminals: Pick<TerminalRoutes, "start" | "ended">;
  tell: (wake: TypedWake) => void;
}): TerminalSteps {
  const holds = (computerId: string) =>
    listsChange(workDevices.version(computerId)?.changes, STEP_TERMINAL_OPENED);
  const computers = (): TerminalStepComputer[] => [
    { id: TERMINAL_HOME_ID, name: homeName(), opens: true, terminals: "here" },
    ...devices
      .list()
      .filter((device) => deviceRunsWork(device.kind) && !isPhone(device))
      .map(
        (device): TerminalStepComputer => ({
          id: device.id,
          name: device.name,
          opens: listsChange(workDevices.version(device.id)?.changes, TERMINAL_STEP),
          holds: holds(device.id),
          terminals: !workDevices.inReach(device.id)
            ? "away"
            : listsChange(workDevices.version(device.id)?.changes, STEP_TERMINAL_HERE)
              ? "here"
              : "older",
        }),
      ),
  ];
  tasks.delivery.terminalComputers.set(computers);
  const endedThere = (computerId: string, runId: string, goOn = () => true) =>
    askUntilEnded(
      async () =>
        terminalStepOrders[TERMINAL_STEP_ENDED_ORDER].response.parse(
          await workDevices.ask(computerId, TERMINAL_STEP_ENDED_ORDER, [runId]),
        ),
      () => goOn() && devices.list().some((device) => device.id === computerId),
    );
  const steps = new TerminalSteps({
    task: (id) => {
      const record = tasks.get(id);
      return record
        ? { key: record.key, status: record.status, action: record.delivery?.captainAction }
        : undefined;
    },
    ready: (id) => tasks.delivery.captainActionReady(id),
    // The step's card can be up again while the run is out (Show the card, or a sweep
    // once a wait set and cleared during the run), so the run that completes the step
    // takes it down, as a device's version that completes one does.
    complete: (id, generation, ran) => {
      if (!tasks.delivery.completeCaptainAction(id, generation, "ran", ran)) return false;
      supervisor.cards.retireTaskCards(id, "answered");
      return true;
    },
    opened: (id, run, last) =>
      run
        ? // A run inside the card leaves it up; any other start puts it away until the end is heard.
          tasks.delivery.deferCaptainAction(id, {
            state: run.here ? "ready" : "deferred",
            opened: run,
          })
        : tasks.delivery.dropTerminalRun(id, last),
    offerAgain: (id) => {
      supervisor.cards.presentRequiredAction(id);
    },
    say: (cardId, text) => {
      supervisor.cards.addMessage(cardId, "host", text);
    },
    computers,
    inFrontOf: (id) => askedInFrontOf(id === TERMINAL_HOME_ID ? null : id, () => devices.list()),
    open: async (computerId, run, told) => {
      if (computerId === TERMINAL_HOME_ID)
        return runInTerminal(run, {
          platform: hostPlatform(),
          opened: () => told("opened"),
          ...(standIns.terminalOpener ? { standIn: standIns.terminalOpener } : {}),
        });
      if (!holds(computerId)) {
        // An older Infinitary answers only the end, so only the asking is known.
        told("asked");
        return terminalStepOrders[TERMINAL_STEP_ORDER].response.parse(
          await workDevices.ask(computerId, TERMINAL_STEP_ORDER, [run]),
        );
      }
      let start: TerminalStepOpened;
      try {
        start = terminalStepOrders[TERMINAL_STEP_START_ORDER].response.parse(
          await workDevices.ask(computerId, TERMINAL_STEP_START_ORDER, [run]),
        );
      } catch {
        // The order may have arrived before its link dropped. It is never sent again, which could
        // open a terminal long after the press: that computer says what became of it, soon or not at all.
        told("asked");
        const until = Date.now() + LOST_START_MS;
        return endedThere(computerId, run.runId, () => Date.now() < until);
      }
      if (start.status !== "opened") return start;
      told("opened");
      return endedThere(computerId, run.runId);
    },
    endedThere,
    startHere: (computerId, run, size) => terminals.start(computerId, { run, ...size }),
    endedHere: (computerId, runId) => terminals.ended(computerId, runId),
    tell,
  });
  supervisor.hostOps.setTerminalSteps(steps);
  for (const task of tasks.listOpen())
    if (task.delivery?.captainAction?.opened) steps.lost(task.id);
  return steps;
}

import type { HomeStep } from "@shared/homeAt";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { addressParts } from "@shared/remoteLogin";
import type { SetUpRun } from "@shared/setUpRun";

/** A step of setting a first mate up on another computer, as its list names it. */
export function stepLabel(step: HomeStep, asked: string): string {
  switch (step) {
    case "key": {
      // Only a typed port is known here; the person's SSH settings may name another.
      const port = addressParts(asked).port;
      return port ? m.devicesHomeStepKey({ port }) : m.devicesHomeStepKeyAny();
    }
    case "sign-in":
      return m.devicesHomeStepSignIn();
    case "look":
      return m.devicesHomeStepLook();
    case "send":
      return m.devicesHomeStepSend();
    case "start":
      return m.devicesHomeStepStart();
    case "connect":
      return m.devicesHomeStepConnect();
    case "sign-up":
      return m.devicesHomeStepSignUp();
  }
}

/**
 * How the setup stands in one line, for Your first mates' menu: how far it
 * has gone, that it waits for an answer, that it stopped, or that it is ready.
 */
export function setUpLine(run: SetUpRun): string {
  if (run.at === "ready") return m.devicesHomeLineReady({ computer: run.name });
  if (run.at === "stopped") return m.devicesHomeLineStopped();
  if (run.at !== "working") return m.devicesHomeLineAsks();
  if (run.cancelling) return m.devicesHomeLineStopping();
  return run.step === "send" && run.sentMb
    ? m.devicesHomeLineSent({ mb: formatNumber(run.sentMb) })
    : m.devicesHomeLineStep({ step: stepLabel(run.step, run.address) });
}

import { CONNECTION_PORT } from "@shared/connection";
import {
  HOME_STEPS,
  type HomeAtRefused,
  type HomeAtStarted,
  type HomeStep,
  homeAtRefusalLines,
  homeConnectLines,
  homeStepsLeft,
} from "@shared/homeAt";
import * as m from "@shared/i18n/messages.generated";
import { joinAtRefusalWords } from "@shared/joinByAddress";
import type { NearbyMacsView } from "@shared/nearbyMacs";
import {
  addressAtPort,
  addressParts,
  lingerWay,
  type RemoteLoginPasswordQuestion,
  remoteLoginWords,
} from "@shared/remoteLogin";
import type { SetUpAsk, SetUpRun } from "@shared/setUpRun";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useShellStore } from "../app/store";
import { Button, StatusDot } from "../design";
import { showFirstMate } from "./FirstMateSwitcher";
import { AddressForm, CopyLine, PasswordStep, useNearby } from "./JoinAnotherMac";
import { sshMustBeOn } from "./NearbyList";
import { stepLabel } from "./setUpWords";
import { joinRefusalWords } from "./viewWords";
import "./joinAnotherMac.css";
import "./setUpThere.css";

/**
 * Setting a first mate up on another computer, from the welcome screen's
 * Another computer and from Settings -> Devices (design skill
 * `components/devices/SetUpThere`, docs/first-launch.md, "Setting it up
 * from here"): the address as Join by its address takes it, then seven
 * steps in a list - read its SSH key, sign in, check its system, send
 * Infinitary, start the first mate there, connect from here, connect a
 * subscription for it - each with what it found once done. The program
 * runs them (`src/main/setUpRun.ts`), so this draws the one run it holds
 * and sends each press: it goes on while this screen is closed. A stop
 * names the step, what to try, and offers Ask again, Set it up with commands
 * and Back. At the end the new one is kept and not shown until Show it and
 * sign in, whose own first launch is the seventh step; a new install goes
 * straight on to it.
 */

export type HomePhase =
  | { at: "address"; refused?: HomeAtRefused }
  | { at: "key"; address: string; line: string }
  | { at: "password"; question: RemoteLoginPasswordQuestion }
  | { at: "account"; name: string }
  | { at: "runs"; address: string; name: string }
  | {
      at: "working";
      step: HomeStep;
      name: string;
      sentMb?: number;
      cancelling?: boolean;
      started?: HomeAtStarted;
    }
  | {
      at: "stopped";
      step: HomeStep;
      name: string;
      lines: [string, string];
      /** The first mate there was started, and keeps running. */
      running: boolean;
      /** Something there changed before it stopped: the footer does not say nothing changed. */
      changed: boolean;
      way?: string;
      started?: HomeAtStarted;
    }
  | { at: "ready"; name: string };

/** What the run is at, as the screen draws it; a stop's facts become its words here. */
export function phaseOf(run: SetUpRun | null): HomePhase {
  if (!run) return { at: "address" };
  switch (run.at) {
    case "key":
      return { at: "key", address: run.asks, line: run.line };
    case "password":
      return { at: "password", question: run.question };
    case "account":
      return { at: "account", name: run.name };
    case "runs":
      return { at: "runs", address: run.there, name: run.name };
    case "working": {
      const { id: _id, address: _address, ...working } = run;
      return working;
    }
    case "ready":
      return { at: "ready", name: run.name };
    case "stopped": {
      const { step, name, changed, started, why } = run;
      if (why.of === "setup" && why.refused.refused === "not-an-address")
        return { at: "address", refused: why.refused };
      return {
        at: "stopped",
        step,
        name,
        changed,
        running: started !== undefined,
        ...stopWords(run),
        ...(started ? { started } : {}),
      };
    }
  }
}

/** Why it stopped and what to try, with the line to run where one helps. */
function stopWords(run: Extract<SetUpRun, { at: "stopped" }>): {
  lines: [string, string];
  way?: string;
} {
  const { why, name, started } = run;
  const at = started?.address ?? run.address;
  switch (why.of) {
    case "setup": {
      const { worksFor, ...refused } = why.refused;
      return { lines: homeAtRefusalLines(refused, run.address, run.changed, worksFor) };
    }
    case "running":
      return { lines: [m.devicesHomeKeepsRunning({ computer: name }), ""] };
    case "not-open":
      return { lines: [m.devicesHomeNotStarted({ computer: name }), m.devicesHomeOrCommands()] };
    case "link":
      return { lines: [joinAtRefusalWords(why.refused, at, why.reach, why.worksFor), ""] };
    case "join":
      if (why.refused === "unreachable" && started) return homeConnectLines(started, name);
      return { lines: [joinRefusalWords(why.refused, name), ""] };
  }
}

export type SetUpThereProps = {
  /** The address it starts with, as typed: Set it up from here brings it. */
  address?: string;
  /** Set it up with commands: the commands route. */
  onCommands: () => void;
  /** Connect to it instead: Join by its address, with this address. */
  onConnect: (address: string) => void;
  /** In Settings: its own words, Cancel on its form, and the way to add a computer instead. */
  settings?: {
    /** The shown first mate's name, which Stay keeps the window on. */
    shown: string;
    onClose: () => void;
    /** Add a computer that takes work instead, with what was typed; absent where none can be added. */
    onAdd?: (address: string) => void;
  };
};

/** One press on the run; a run that ended meanwhile takes it as nothing. */
function press(ask: SetUpAsk): Promise<boolean> {
  return window.infinitary.devices.setUpDo(ask).then(
    ({ ok }) => ok,
    () => false,
  );
}

/** Done with the run, as Back and the welcome's own back are: one under way stops as Cancel stops it. */
export function leaveSetUp(): void {
  const run = useShellStore.getState().setUpRun;
  if (run) void press({ do: "leave", run: run.id });
}

export function SetUpThere({ onCommands, onConnect, settings, ...props }: SetUpThereProps) {
  const run = useShellStore((s) => s.setUpRun);
  const asked = run?.address;
  const [address, setAddress] = useState(() => addressParts(asked ?? props.address ?? "").address);
  const [port, setPort] = useState(() => addressParts(asked ?? props.address ?? "").port);
  const [account, setAccount] = useState<string | null>(null);
  const [refused, setRefused] = useState<HomeAtRefused | null>(null);
  const ran = phaseOf(run);
  const phase: HomePhase = ran.at === "address" && refused ? { at: "address", refused } : ran;
  const nearby = useNearby(phase.at === "address");
  // Back to the form finds the address the run was asked with still in it.
  useEffect(() => {
    if (!asked) return;
    const parts = addressParts(asked);
    setAddress(parts.address);
    setPort(parts.port);
  }, [asked]);
  // Its end is notified only where no window draws it.
  useEffect(() => {
    void press({ do: "watch", on: true });
    return () => void press({ do: "watch", on: false });
  }, []);
  const ask = (ask: SetUpAsk) => void press(ask);
  const leave = () => run && ask({ do: "leave", run: run.id });
  const toAddress = async () => {
    const at = addressAtPort(address, port);
    setRefused(at ? null : { refused: "not-an-address", step: "key" });
    if (at && !(await press({ do: "start", address: at })))
      setRefused({ refused: "failed", step: "key" });
  };
  return (
    <SetUpThereView
      phase={phase}
      address={address}
      port={port}
      account={account ?? nearby.user ?? ""}
      nearby={nearby}
      asked={asked ?? ""}
      onAddress={setAddress}
      onPort={setPort}
      onAccount={setAccount}
      onContinueAddress={() => void toAddress()}
      onKeyYes={(line) => run && ask({ do: "key", run: run.id, line })}
      onPassword={(password) => run && ask({ do: "password", run: run.id, password })}
      onAccountYes={() => run && ask({ do: "account", run: run.id })}
      onConnect={() => {
        if (phase.at !== "runs") return;
        leave();
        onConnect(phase.address);
      }}
      onCancel={() => run && ask({ do: "cancel", run: run.id })}
      onAskAgain={() => run && ask({ do: "again", run: run.id })}
      onBack={leave}
      onCommands={() => {
        leave();
        onCommands();
      }}
      onShow={() => {
        if (run?.at === "ready") void showFirstMate(run.firstMate, { menu: false });
      }}
      {...(settings
        ? {
            settings: {
              ...settings,
              onClose: () => {
                leave();
                settings.onClose();
              },
            },
          }
        : {})}
    />
  );
}

export type SetUpThereViewProps = {
  phase: HomePhase;
  address: string;
  port: string;
  account: string;
  nearby: NearbyMacsView;
  /** The address as asked, with its port. */
  asked: string;
  onAddress: (address: string) => void;
  onPort: (port: string) => void;
  onAccount: (account: string) => void;
  onContinueAddress: () => void;
  onKeyYes: (line: string) => void;
  onPassword: (password: string) => void;
  onAccountYes: () => void;
  onConnect: () => void;
  onCancel: () => void;
  onAskAgain: () => void;
  onBack: () => void;
  onCommands: () => void;
  /** Show the one just set up, whose own welcome connects its subscription. */
  onShow?: () => void;
  settings?: SetUpThereProps["settings"];
};

/** The address form's fields: the welcome's own back leaves this form, and in Settings its Cancel does. */
function fields({ onCancel: _steps, ...props }: SetUpThereViewProps) {
  return props.settings ? { ...props, onCancel: props.settings.onClose } : props;
}

/** The screen for each phase; drawn alone by the tests. */
export function SetUpThereView(props: SetUpThereViewProps) {
  const { phase, settings } = props;
  const mustBeOn = sshMustBeOn();
  const frame = useRef<HTMLDivElement>(null);
  // A phase arrives minutes later by itself, while the person may type elsewhere: it takes
  // the focus the last one's control left behind, never one that is somewhere else.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each phase draws its own controls.
  useLayoutEffect(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    frame.current
      ?.querySelector<HTMLElement>("[data-takes-focus], [data-join-password] input")
      ?.focus();
  }, [phase.at]);
  return (
    <div
      ref={frame}
      className="fm-connect-aside-frame fm-join-aside fm-home"
      data-home-at={phase.at}
    >
      {phase.at === "address" && (
        <>
          <AddressForm
            {...fields(props)}
            id="home"
            head={settings ? m.devicesFirstMatesSetUp() : m.devicesHomeAddressHead()}
            sub={
              settings
                ? m.devicesHomeAddressSub({ mustBeOn })
                : m.devicesJoinAddressSub({ mustBeOn })
            }
            warning={
              phase.refused && (
                <p className="fm-join-warn" role="alert" data-home-warn="">
                  <StatusDot tone="warn" label={m.devicesJoinNotJoined()} nativeTitle={false} />
                  <span>{homeAtRefusalLines(phase.refused, props.address.trim())[0]}</span>
                </p>
              )
            }
          />
          <div className="fm-join-buttons">
            <Button variant="ghost" size="sm" data-home-commands="" onClick={props.onCommands}>
              {m.devicesHomeCommands()}
            </Button>
          </div>
          {settings?.onAdd && (
            <div className="fm-join-other" data-home-add-instead="">
              <span className="fm-join-sub">
                {m.devicesHomeAddInstead({ name: settings.shown })}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => settings.onAdd?.(joinedAddress(props.address, props.port))}
              >
                {m.devicesHomeAddInsteadButton()}
              </Button>
            </div>
          )}
        </>
      )}
      {phase.at === "key" && (
        <div data-home-key={phase.address}>
          <p className="fm-join-head">{remoteLoginWords.confirmQuestion(phase.address)[0]}</p>
          <p className="fm-join-sub">{remoteLoginWords.confirmQuestion(phase.address)[1]}</p>
          <div className="fm-devices-check" data-home-key-line="">
            {phase.line}
          </div>
          <div className="fm-join-buttons">
            <Button variant="primary" size="sm" onClick={() => props.onKeyYes(phase.line)}>
              {m.devicesJoinKeyYes()}
            </Button>
            <Button variant="ghost" size="sm" data-takes-focus="" onClick={props.onBack}>
              {m.devicesJoinCancel()}
            </Button>
          </div>
        </div>
      )}
      {phase.at === "password" && (
        <PasswordStep
          question={phase.question}
          onPassword={props.onPassword}
          onKeyCancel={props.onBack}
          autoFocus={false}
        />
      )}
      {phase.at === "account" && (
        <div data-home-account="">
          <p className="fm-join-head">{m.devicesHomeRoot({ computer: phase.name })}</p>
          <p className="fm-join-sub">{m.devicesHomeAccountAsk()}</p>
          <div className="fm-join-buttons">
            <Button variant="primary" size="sm" data-takes-focus="" onClick={props.onAccountYes}>
              {m.devicesHomeAccountMake()}
            </Button>
            <Button variant="ghost" size="sm" onClick={props.onBack}>
              {m.devicesJoinCancel()}
            </Button>
          </div>
        </div>
      )}
      {phase.at === "runs" && (
        <div data-home-runs="">
          <p className="fm-join-head">{m.devicesHomeRuns({ computer: phase.name })}</p>
          <p className="fm-join-sub">{m.devicesHomeRunsAsk()}</p>
          <div className="fm-join-buttons">
            <Button variant="primary" size="sm" data-takes-focus="" onClick={props.onConnect}>
              {m.devicesHomeRunsConnect()}
            </Button>
            <Button variant="ghost" size="sm" onClick={props.onBack}>
              {m.devicesHomeBack()}
            </Button>
          </div>
        </div>
      )}
      {(phase.at === "working" || phase.at === "stopped") && <Steps {...props} phase={phase} />}
      {phase.at === "ready" && (
        <div data-home-ready="" role="status">
          <p className="fm-join-head">{m.devicesHomeReady({ computer: phase.name })}</p>
          <p className="fm-join-sub">{m.devicesHomeReadySay()}</p>
          <div className="fm-join-buttons">
            <Button
              variant="primary"
              size="sm"
              data-takes-focus=""
              data-home-show=""
              onClick={props.onShow}
            >
              {m.devicesHomeShow()}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              data-home-stay=""
              onClick={settings?.onClose ?? props.onBack}
            >
              {settings?.shown
                ? m.devicesHomeStayOn({ name: settings.shown })
                : m.devicesHomeStay()}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** What was typed, as one address another form takes; a port that is not one is left out. */
function joinedAddress(address: string, port: string): string {
  return addressAtPort(address, port) ?? address.trim();
}

/** What a step found, said beside it once done; empty where it found nothing to say. */
function stepDetail(
  step: HomeStep,
  phase: Extract<HomePhase, { at: "working" | "stopped" }>,
  asked: string,
): string {
  const started = phase.started;
  switch (step) {
    case "sign-in":
      return addressParts(started?.address ?? asked).address;
    case "look":
      return phase.name;
    case "send":
      return phase.at === "working" && phase.sentMb
        ? m.devicesHomeSentMb({ mb: String(phase.sentMb) })
        : "";
    case "start":
      return started && !started.lingerOff && !started.waitsForLogin ? m.devicesHomeStartOn() : "";
    case "connect":
      return m.devicesHomePort({ port: String(CONNECTION_PORT) });
    case "sign-up":
      return m.devicesHomeSignsIn();
    default:
      return "";
  }
}

/**
 * The seven steps, the one under way lit, each done step with what it
 * found, and a stop's lines under the step it stopped at with its three
 * ways on.
 */
function Steps(
  props: SetUpThereViewProps & { phase: Extract<HomePhase, { at: "working" | "stopped" }> },
) {
  const { phase, asked } = props;
  const now = HOME_STEPS.indexOf(phase.step);
  const started = phase.started;
  const left = homeStepsLeft(phase.step);
  return (
    <div data-home-steps={phase.step}>
      <p className="fm-join-head">{m.devicesHomeTitle({ computer: phase.name })}</p>
      <p className="fm-join-sub fm-home-address" data-home-address="">
        {addressParts(started?.address ?? asked).address}
      </p>
      <ol className="fm-home-steps">
        {HOME_STEPS.map((step, index) => {
          const state =
            index < now
              ? "done"
              : index > now
                ? "next"
                : phase.at === "stopped"
                  ? "stopped"
                  : "current";
          // A done step says what it found, the step under way how far it has gone,
          // and the last two where they happen before they start.
          const shows = state !== "next" || step === "connect" || step === "sign-up";
          const detail = shows ? stepDetail(step, phase, asked) : "";
          return (
            <li
              key={step}
              className="fm-home-step"
              data-home-step={step}
              data-state={state}
              aria-current={state === "current" ? "step" : undefined}
            >
              <StatusDot
                tone={
                  state === "done"
                    ? "ok"
                    : state === "current"
                      ? "busy"
                      : state === "stopped"
                        ? "warn"
                        : "idle"
                }
                label={stepLabel(step, asked)}
                nativeTitle={false}
              />
              <span className="fm-home-step-name">{stepLabel(step, asked)}</span>
              {detail && <span className="fm-home-step-detail">{detail}</span>}
            </li>
          );
        })}
      </ol>
      {phase.at === "working" && started?.waitsForLogin && (
        <p className="fm-join-sub" role="status" data-home-waits-login="">
          {m.devicesHomeWaitsLogin({ computer: phase.name })}
        </p>
      )}
      {started?.lingerOff && started.user && (
        <div data-home-linger="">
          <p className="fm-join-sub">{m.devicesHomeLinger({ computer: phase.name })}</p>
          <CopyLine name="way" text={lingerWay(started.user)} />
        </div>
      )}
      {phase.at === "working" && (
        <div className="fm-join-buttons">
          <Button
            variant="ghost"
            size="sm"
            data-takes-focus=""
            disabled={phase.cancelling}
            data-home-cancel=""
            onClick={props.onCancel}
          >
            {m.devicesJoinCancel()}
          </Button>
        </div>
      )}
      {phase.at === "stopped" && (
        <div data-home-stopped="">
          <p className="fm-join-warn" role="alert" data-home-warn="">
            <StatusDot tone="warn" label={stepLabel(phase.step, asked)} nativeTitle={false} />
            <span>{phase.lines[0]}</span>
          </p>
          {phase.lines[1] && <p className="fm-join-sub fm-home-way">{phase.lines[1]}</p>}
          {phase.way && <CopyLine name="way" text={phase.way} />}
          <div className="fm-join-buttons">
            <Button
              variant="primary"
              size="sm"
              data-takes-focus=""
              data-home-ask-again=""
              onClick={props.onAskAgain}
            >
              {m.devicesHomeAskAgain()}
            </Button>
            <Button variant="secondary" size="sm" data-home-commands="" onClick={props.onCommands}>
              {m.devicesHomeCommands()}
            </Button>
            <Button variant="ghost" size="sm" data-home-back="" onClick={props.onBack}>
              {m.devicesHomeBack()}
            </Button>
          </div>
          {left > 0 && (phase.running || !phase.changed) && (
            <p className="fm-join-left fm-home-left" data-home-left="">
              {phase.running
                ? m.devicesHomeLeftRunning({ count: left, computer: phase.name })
                : m.devicesHomeLeftNothing({ count: left, computer: phase.name })}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

import * as m from "@shared/i18n/messages.generated";
import { GATE_COMMANDS, MAC_COMMAND } from "../app/firstRunGateWords";
import { Button } from "../design";
import { useCopied } from "../settings/DevicesLinks";
import { SettingError } from "../settings/settingRows";
import "./joinAnotherMac.css";
import "../app/firstRunGate.css";

/**
 * Another computer, by commands (docs/run.md): install Infinitary there,
 * start it at boot, make a link, and paste that link in One already
 * running's paste box, which the last step opens.
 */
export function CommandsRoute({
  onPaste,
  onBack,
}: {
  onPaste: () => void;
  /** Back to the form, in Settings; the welcome has a back of its own. */
  onBack?: () => void;
}) {
  return (
    <div className="fm-connect-aside-frame fm-join-aside fm-gate-commands" data-gate-commands="">
      <p className="fm-join-head">{m.shellGateCommandsHead()}</p>
      <ol className="fm-gate-steps">
        <li>{m.shellGateCommandsInstall()}</li>
        <li>
          <span>{m.shellGateCommandsStart()}</span>
          <CommandLine text={GATE_COMMANDS.start} name="start" />
        </li>
        <li>
          <span>{m.shellGateCommandsLink()}</span>
          <CommandLine text={GATE_COMMANDS.link} name="link" />
        </li>
        <li>
          <span>{m.shellGateCommandsPaste()}</span>
          <Button variant="primary" size="sm" data-gate-paste="" onClick={onPaste}>
            {m.devicesJoinPasteChip()}
          </Button>
        </li>
      </ol>
      <p className="fm-join-sub fm-gate-mac">{m.shellGateCommandsMac({ path: MAC_COMMAND })}</p>
      {onBack && (
        <div className="fm-join-buttons">
          <Button variant="ghost" size="sm" data-gate-commands-back="" onClick={onBack}>
            {m.devicesHomeBack()}
          </Button>
        </div>
      )}
    </div>
  );
}

/** One command to run on the other computer, with its own Copy. */
function CommandLine({ text, name }: { text: string; name: string }) {
  const [copied, copy] = useCopied();
  return (
    <>
      <div className="fm-join-copy" data-gate-command={name}>
        <code className="fm-devices-link">{text}</code>
        <Button variant="secondary" size="sm" type="button" onClick={() => void copy(text)}>
          {copied === "copied" ? m.settingsDevicesCopied() : m.devicesJoinSetUpCopy()}
        </Button>
      </div>
      {copied === "failed" && <SettingError error={m.devicesJoinSetUpCopyFailed()} />}
    </>
  );
}

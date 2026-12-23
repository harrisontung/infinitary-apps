import { OPENROUTER_PROVIDER_ID } from "@shared/budgetProviders";
import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  LIVE_VOICE_APPROVAL_VERSION,
  LIVE_VOICE_SOURCES,
  type LiveVoiceCatalog,
  type LiveVoiceCatalogVoice,
  type LiveVoiceLock,
  type LiveVoiceModel,
  type LiveVoiceMoves,
  type LiveVoicePick,
  type LiveVoiceSource,
  type LiveVoiceView,
  liveVoiceCheckLine,
  liveVoiceConsent,
  liveVoiceMoves,
  liveVoiceSourceName,
  NOVA_VOICE_REGIONS,
  OPENAI_VOICE_ADDRESS,
} from "@shared/liveVoice";
import { BEDROCK_PROVIDER_ID, GROK_PROVIDER_ID } from "@shared/providers";
import { type CSSProperties, useCallback, useEffect, useState } from "react";
import { CustomApiDialog, CustomApiForm } from "../accounts/CustomApiForm";
import { useShellStore } from "../app/store";
import { Button, Input, RowMenu, type RowMenuItem } from "../design";
import { ConsentDialog } from "../design/core/ConsentDialog";
import { arrivalOf } from "./accountArrival";
import { MODELS_WORDS } from "./modelsWords";

/** Where Google lists the person's Gemini keys. */
const GEMINI_KEYS_URL = "aistudio.google.com/apikey";

/** The name a new connection for OpenAI's voices is filled in with. */
// i18n-exempt: a product's own name
const OPENAI_CONNECTION_NAME = "OpenAI";

const LABEL_STYLE = {
  fontSize: "var(--text-xs)",
  fontWeight: 500,
  letterSpacing: "var(--tracking-label)",
  textTransform: "uppercase",
  color: "var(--fg-3)",
} as const;

const NOTE_STYLE: CSSProperties = { fontSize: "var(--text-xs)", color: "var(--fg-3)" };

/** Where a locked source's sign-in starts: its provider's Add account in Intelligence. */
const SIGN_IN_PROVIDER: Record<"xai" | "bedrock" | "openrouter", string> = {
  xai: GROK_PROVIDER_ID,
  bedrock: BEDROCK_PROVIDER_ID,
  openrouter: OPENROUTER_PROVIDER_ID,
};

type Dialog = { kind: "approve"; model: LiveVoiceModel } | { kind: "key" } | { kind: "openai" };

/** Read at each use: a window drawn without the app's bridge, as a test draws it, reads nothing. */
function modelsApi() {
  return window.infinitary.models;
}

const keyOf = (pick: LiveVoicePick) => `${pick.source}/${pick.model}`;

/** A model and its provider, since two providers may offer the same model. */
function lineOf(model: Pick<LiveVoiceModel, "name" | "source">): string {
  return m.settingsLiveVoiceLine({
    model: model.name,
    provider: liveVoiceSourceName(model.source),
  });
}

/** A voice's own name in the list, which says the provider in between for OpenRouter's. */
function nameOf(source: LiveVoiceSource, voice: Pick<LiveVoiceCatalogVoice, "name">): string {
  return source === "openrouter"
    ? m.settingsLiveVoiceThrough({ model: voice.name, provider: liveVoiceSourceName(source) })
    : m.settingsLiveVoiceVoiceName({ model: voice.name });
}

const MOVES: Record<LiveVoiceMoves, () => string> = {
  full: m.settingsLiveVoiceMovesFull,
  answers: m.settingsLiveVoiceMovesAnswers,
  talks: m.settingsLiveVoiceMovesTalks,
};

const PRICE: Record<LiveVoiceSource, () => string> = {
  xai: m.settingsLiveVoicePriceGrok,
  gemini: m.settingsLiveVoicePriceGemini,
  openai: m.settingsLiveVoicePriceOpenai,
  bedrock: m.settingsLiveVoicePriceBedrock,
  openrouter: m.settingsLiveVoicePriceOpenrouter,
};

/** What a locked source needs, whatever the person has. */
function needOf(source: LiveVoiceSource): string {
  switch (source) {
    case "xai":
      return m.settingsLiveVoiceNeedGrok();
    case "gemini":
      return m.settingsLiveVoiceNeedGemini();
    case "openai":
      return m.settingsLiveVoiceNeedOpenai({ address: OPENAI_VOICE_ADDRESS });
    case "bedrock":
      return m.settingsLiveVoiceNeedBedrock({ regions: formatList(NOVA_VOICE_REGIONS) });
    case "openrouter":
      return m.settingsLiveVoiceNeedOpenrouter();
  }
}

/** Why a sign-in or key the person has does not count; nothing when they have none. */
function whyOf(source: LiveVoiceSource, reason: LiveVoiceLock): string | undefined {
  const provider = liveVoiceSourceName(source);
  switch (reason) {
    case "no-account":
      return undefined;
    case "no-key":
      return source === "openai" ? m.settingsLiveVoiceWhyOpenaiNoKey() : undefined;
    case "key-only":
      return m.settingsLiveVoiceWhyKeyOnly();
    case "paused":
      return source === "openai"
        ? m.settingsLiveVoiceWhyOpenaiPaused()
        : m.settingsLiveVoiceWhyPaused({ provider });
    case "signed-out":
      return m.settingsLiveVoiceWhySignedOut({ provider });
    case "key-rejected":
      return m.settingsLiveVoiceKeyRejected();
    case "no-storage":
      return m.settingsLiveVoiceWhyNoStorage();
    case "other-plan":
      return m.settingsLiveVoiceWhyOtherPlan();
    case "no-profile":
      return m.settingsLiveVoiceWhyNoProfile();
    case "region":
      return m.settingsLiveVoiceWhyRegion();
    case "custom-address":
      return source === "bedrock"
        ? m.settingsLiveVoiceWhyBedrockAddress()
        : m.settingsLiveVoiceWhyOpenaiAddress({ address: OPENAI_VOICE_ADDRESS });
    case "key-command":
      return m.settingsLiveVoiceWhyOpenaiCommand();
  }
}

/** The step that unlocks a source, or none where nothing here can. */
function unlockWords(source: LiveVoiceSource, reason: LiveVoiceLock): string | undefined {
  switch (source) {
    case "xai":
      return m.settingsLiveVoiceUnlockGrok();
    case "gemini":
      if (reason === "no-storage") return undefined;
      return reason === "key-rejected"
        ? m.settingsLiveVoiceReplaceKey()
        : m.settingsLiveVoiceAddKey();
    case "openai":
      return m.settingsLiveVoiceUnlockOpenai();
    case "bedrock":
      return m.settingsLiveVoiceUnlockBedrock();
    case "openrouter":
      return m.settingsLiveVoiceUnlockOpenrouter();
  }
}

/**
 * Every source as the list draws it. A first mate's computer from before
 * the catalog sends only the voices its sign-ins reach, so only those show.
 */
export function catalogOf(view: LiveVoiceView): LiveVoiceCatalog[] {
  if (view.sources) return view.sources;
  return LIVE_VOICE_SOURCES.flatMap((source): LiveVoiceCatalog[] => {
    const voices = view.models
      .filter((row) => row.source === source)
      .map(({ model, name, refused }) => ({
        model,
        name,
        moves: liveVoiceMoves({ source, model }),
        ...(refused ? { refused } : {}),
      }));
    return voices.length ? [{ source, state: "ready", voices }] : [];
  });
}

/**
 * The Live voice group (docs/live-voice.md, "Settings"): every provider the
 * app can hold a call through, in the open. A ready provider's voices are
 * radio rows saying what each can do on a call and what it costs; a locked
 * one says what it needs, why a sign-in the person has does not count, and
 * offers the one step that unlocks it. A first pick of a source goes through
 * its approval screen, and every new pick holds one short test call before
 * it is kept. The Gemini key has its own write-only form; nothing here reads
 * one back. The list is read again when the accounts change (`accountsKey`),
 * when the key changes and when an unlock step closes.
 */
export function LiveVoiceGroup({ accountsKey = "" }: { accountsKey?: string }) {
  const callsShown = useShellStore((s) => s.callsShown);
  const [view, setView] = useState<LiveVoiceView | null>(null);
  const [checking, setChecking] = useState<LiveVoiceModel | null>(null);
  /**
   * The model this window's newest test call tried, for a home from before
   * the view named it (`tried`). A failed test call keeps the earlier pick,
   * so the line names the tried model, never the pick.
   */
  const [checked, setChecked] = useState<LiveVoiceModel | null>(null);
  /** A pick the first mate's computer refused, beside its row. */
  const [refusal, setRefusal] = useState<{ key: string; text: string } | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  /** The key as it is typed, cleared once kept or the dialog closes. */
  const [keyDraft, setKeyDraft] = useState("");
  const [keySaving, setKeySaving] = useState(false);
  const [keyProblem, setKeyProblem] = useState<string | null>(null);

  const read = useCallback(() => {
    let live = true;
    void modelsApi()
      .liveVoice()
      .then((next) => live && setView(next))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change of accounts is the reason to read again
  useEffect(read, [read, accountsKey]);

  if (!view) return null;
  const keyKept = view.geminiKey === "kept" || view.geminiKey === "rejected";
  // Secrets sends a person here to remove a key kept on an alpha, whatever build runs now.
  if (!callsShown && !keyKept) return null;

  const removeKey: RowMenuItem = {
    id: "remove-key",
    label: m.settingsLiveVoiceRemoveKey(),
    onSelect: () =>
      void modelsApi()
        .removeLiveVoiceKey()
        .then(setView, () => {}),
  };
  const keyMenu = (items: RowMenuItem[]) => (
    <RowMenu label={m.settingsLiveVoiceKeyActions()} items={items} size={24} />
  );

  const shell = (children: React.ReactNode) => (
    <div
      data-slot-group="live-voice"
      style={{
        background: "var(--bg-2)",
        border: "1px solid var(--line-1)",
        borderRadius: "var(--radius-m)",
        padding: "10px 12px",
        display: "flex",
        flexDirection: "column",
        gap: 8,
        minWidth: 0,
      }}
    >
      <div style={{ display: "flex", alignItems: "baseline", gap: 10, minWidth: 0 }}>
        <span style={LABEL_STYLE}>{m.settingsLiveVoiceHeading()}</span>
        <span style={{ ...NOTE_STYLE, minWidth: 0, flex: 1 }}>{m.settingsLiveVoiceSubtitle()}</span>
      </div>
      {children}
    </div>
  );

  if (!callsShown)
    return shell(
      <div
        data-live-voice-source="gemini"
        style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}
      >
        <span style={{ ...NOTE_STYLE, flex: 1 }}>{liveVoiceSourceName("gemini")}</span>
        {keyMenu([removeKey])}
      </div>,
    );

  const choose = (model: LiveVoiceModel, approve: boolean) => {
    setChecking(model);
    setChecked(model);
    setRefusal(null);
    void modelsApi()
      .setLiveVoice({
        pick: { source: model.source, model: model.model },
        ...(approve ? { approve: LIVE_VOICE_APPROVAL_VERSION } : {}),
      })
      .then(setView, () =>
        setRefusal({
          key: keyOf(model),
          text: m.settingsLiveVoicePickFailed({ model: model.name }),
        }),
      )
      .finally(() => setChecking(null));
  };
  const turnOff = () => {
    setRefusal(null);
    void modelsApi()
      .setLiveVoice({ pick: null })
      .then(setView, () => {});
  };
  const approved = (source: LiveVoiceSource) =>
    (view.approvals[source] ?? 0) >= view.approvalVersion;
  const unlock = (source: LiveVoiceSource) => {
    if (source === "gemini") setDialog({ kind: "key" });
    else if (source === "openai") setDialog({ kind: "openai" });
    else
      useShellStore.setState({
        accountArrival: arrivalOf({
          target: "subscriptions",
          addAccount: SIGN_IN_PROVIDER[source],
        }),
      });
  };

  const closeDialog = () => {
    setKeyDraft("");
    setKeyProblem(null);
    setDialog(null);
  };
  const saveKey = () => {
    const key = keyDraft.trim();
    if (!key || keySaving) return;
    setKeySaving(true);
    setKeyProblem(null);
    void modelsApi()
      .setLiveVoiceKey(key)
      .then(
        (next) => {
          setView(next);
          closeDialog();
        },
        () => setKeyProblem(m.settingsLiveVoiceKeyNotKept()),
      )
      .finally(() => setKeySaving(false));
  };

  const catalog = catalogOf(view);
  const pickKey = view.pick ? keyOf(view.pick) : null;
  // The home keeps the tried model with the check, so Settings opened again still names it.
  const tried = view.tried ?? checked;
  const triedKey = tried ? keyOf(tried) : null;
  const statusOf = (source: LiveVoiceSource, voice: LiveVoiceCatalogVoice): string | undefined => {
    const key = keyOf({ source, model: voice.model });
    if (checking)
      return keyOf(checking) === key
        ? m.settingsLiveVoiceChecking({ model: voice.name })
        : undefined;
    if (refusal?.key === key) return refusal.text;
    if (view.check && triedKey === key) return liveVoiceCheckLine(view.check, { name: voice.name });
    return undefined;
  };
  // Call with no voice picked lands on the first voice it could pick, else the first unlock step.
  const firstReady = catalog.find((entry) => entry.state === "ready" && entry.voices.length);
  const landing = firstReady
    ? `voice:${keyOf({ source: firstReady.source, model: firstReady.voices[0]?.model ?? "" })}`
    : catalog.find((entry) => entry.state === "locked" && unlockWords(entry.source, entry.reason))
        ?.source;

  // A pick no row carries - a voice its provider no longer lists, or a provider an older
  // first mate's computer leaves out - is still named, so the list never reads as nothing picked.
  const pickDrawn =
    !view.pick ||
    catalog.some((entry) =>
      entry.state === "ready"
        ? entry.source === view.pick?.source &&
          entry.voices.some((voice) => voice.model === view.pick?.model)
        : entry.source === view.pick?.source,
    );
  const pickName =
    view.models.find((row) => row.source === view.pick?.source && row.model === view.pick?.model)
      ?.name ?? view.pick?.model;

  return shell(
    <>
      <div
        role="radiogroup"
        aria-label={m.settingsLiveVoiceHeading()}
        data-live-voice-list=""
        style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}
      >
        <VoiceRow
          checked={!view.pick}
          disabled={checking !== null}
          name={m.settingsLiveVoiceCallsOff()}
          about={m.settingsLiveVoiceCallsOffNote()}
          data={{ "data-live-voice-off": "" }}
          onPick={turnOff}
        />
        {!pickDrawn && pickName && (
          <span data-live-voice-pick-gone="" style={{ ...NOTE_STYLE, color: "var(--warn)" }}>
            {m.settingsLiveVoiceUnavailable({ model: pickName })}
          </span>
        )}
        {catalog.map((entry) => {
          const provider = liveVoiceSourceName(entry.source);
          const pickedHere = view.pick?.source === entry.source;
          return (
            <section
              key={entry.source}
              aria-label={provider}
              data-live-voice-source={entry.source}
              data-state={entry.state}
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 2,
                borderBlockStart: "1px solid var(--line-1)",
                paddingBlockStart: 6,
                marginBlockStart: 4,
                minWidth: 0,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 24 }}>
                <span style={LABEL_STYLE}>{m.settingsLiveVoiceProviderName({ provider })}</span>
                <span
                  style={{
                    ...NOTE_STYLE,
                    fontFamily: "var(--font-mono)",
                    color: entry.state === "ready" ? "var(--ok)" : "var(--fg-3)",
                    flex: 1,
                  }}
                >
                  {entry.state === "ready"
                    ? m.settingsLiveVoiceStateReady()
                    : m.settingsLiveVoiceStateLocked()}
                </span>
                {entry.source === "gemini" &&
                  keyKept &&
                  keyMenu([
                    {
                      id: "key",
                      label: m.settingsLiveVoiceReplaceKey(),
                      onSelect: () => setDialog({ kind: "key" }),
                    },
                    removeKey,
                  ])}
              </div>
              {entry.state === "ready" ? (
                entry.voices.length ? (
                  entry.voices.map((voice) => {
                    const key = keyOf({ source: entry.source, model: voice.model });
                    const model: LiveVoiceModel = {
                      source: entry.source,
                      model: voice.model,
                      name: voice.name,
                    };
                    return (
                      <VoiceRow
                        key={key}
                        checked={pickKey === key}
                        disabled={checking !== null}
                        name={nameOf(entry.source, voice)}
                        label={lineOf(model)}
                        about={m.settingsLiveVoiceAbout({
                          moves: MOVES[voice.moves](),
                          price: PRICE[entry.source](),
                        })}
                        {...(voice.refused ? { warning: m.settingsLiveVoiceCannotCall() } : {})}
                        status={statusOf(entry.source, voice)}
                        data={{
                          "data-live-voice-voice": key,
                          ...(landing === `voice:${key}` ? { "data-live-voice-land": "" } : {}),
                        }}
                        onPick={() => {
                          if (pickKey === key && view.state === "ready") return;
                          if (approved(entry.source)) choose(model, false);
                          else setDialog({ kind: "approve", model });
                        }}
                      />
                    );
                  })
                ) : (
                  <span style={NOTE_STYLE}>{m.settingsLiveVoiceGeminiNone()}</span>
                )
              ) : (
                <LockedRow
                  source={entry.source}
                  reason={entry.reason}
                  names={
                    entry.voices.length
                      ? m.settingsLiveVoiceVoiceList({
                          names: formatList(
                            entry.voices.map((voice) => nameOf(entry.source, voice)),
                          ),
                        })
                      : m.settingsLiveVoiceGeminiVoices()
                  }
                  pickGone={pickedHere}
                  land={landing === entry.source}
                  onUnlock={() => unlock(entry.source)}
                />
              )}
            </section>
          );
        })}
      </div>
      {dialog?.kind === "approve" && (
        <ConsentDialog
          title={m.settingsLiveVoiceTurnOnTitle({ model: dialog.model.name })}
          facts={MODELS_WORDS.decisionDisclosureLabels.map(
            (label, index) => [label, liveVoiceConsent(dialog.model)[index] ?? ""] as const,
          )}
          act={m.settingsLiveVoiceTurnOn()}
          onClose={closeDialog}
          onAct={() => {
            choose(dialog.model, true);
            closeDialog();
          }}
        />
      )}
      {dialog?.kind === "key" && (
        <ConsentDialog
          title={m.settingsLiveVoiceKeyTitle()}
          facts={[[MODELS_WORDS.decisionDisclosureLabels[0], m.settingsLiveVoiceKeyNote()]]}
          act={m.settingsLiveVoiceKeySave()}
          actDisabled={!keyDraft.trim() || keySaving}
          onClose={closeDialog}
          onAct={saveKey}
        >
          <div
            aria-busy={keySaving}
            style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}
          >
            <Input
              // Write-only: the field starts empty every time, and no call here returns a kept key.
              type="password"
              mono
              autoComplete="off"
              aria-label={m.settingsLiveVoiceKeyLabel()}
              placeholder={m.settingsLiveVoiceKeyPlaceholder()}
              value={keyDraft}
              disabled={keySaving}
              onChange={(event) => setKeyDraft(event.target.value)}
            />
            <span style={NOTE_STYLE}>{m.settingsLiveVoiceKeysFrom({ url: GEMINI_KEYS_URL })}</span>
            <span
              role="alert"
              data-live-voice-key-problem=""
              style={{ ...NOTE_STYLE, color: "var(--danger)" }}
            >
              {keyProblem}
            </span>
          </div>
        </ConsentDialog>
      )}
      {dialog?.kind === "openai" && (
        <CustomApiDialog
          onClose={() => {
            closeDialog();
            read();
          }}
        >
          <CustomApiForm
            preset={{ label: OPENAI_CONNECTION_NAME, baseUrl: OPENAI_VOICE_ADDRESS }}
            onClose={() => {
              closeDialog();
              read();
            }}
            onSaved={read}
          />
        </CustomApiDialog>
      )}
    </>,
  );
}

/** One choice in the list: a radio row with its name, what it does and costs, and its own status line. */
function VoiceRow({
  checked,
  disabled,
  name,
  label,
  about,
  warning,
  status,
  data,
  onPick,
}: {
  checked: boolean;
  disabled: boolean;
  name: string;
  /** Its name with its provider, where the row's own name leaves the provider out. */
  label?: string;
  about: string;
  warning?: string;
  status?: string | undefined;
  data: Record<string, string>;
  onPick: () => void;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
      <Button
        variant="ghost"
        size="sm"
        role="radio"
        aria-checked={checked}
        {...(label ? { "aria-label": label } : {})}
        disabled={disabled}
        onClick={onPick}
        {...data}
        style={{
          justifyContent: "flex-start",
          height: "auto",
          paddingBlock: 6,
          textAlign: "start",
          whiteSpace: "normal",
          lineHeight: 1.4,
          flexShrink: 1,
          width: "100%",
        }}
      >
        <span style={{ display: "flex", alignItems: "flex-start", gap: 10, minWidth: 0 }}>
          <span
            aria-hidden="true"
            style={{
              flexShrink: 0,
              marginBlockStart: 3,
              width: 10,
              height: 10,
              borderRadius: "50%",
              border: `1px solid ${checked ? "var(--accent)" : "var(--line-2)"}`,
              background: checked ? "var(--accent)" : "transparent",
            }}
          />
          <span
            style={{ display: "flex", flexDirection: "column", alignItems: "start", minWidth: 0 }}
          >
            <span style={{ color: "var(--fg-1)" }}>{name}</span>
            <span style={{ ...NOTE_STYLE, whiteSpace: "normal" }}>{about}</span>
            {warning && <span style={{ ...NOTE_STYLE, color: "var(--warn)" }}>{warning}</span>}
          </span>
        </span>
      </Button>
      <div
        role="status"
        style={{
          fontFamily: "var(--font-mono)",
          fontSize: "var(--text-xs)",
          color: "var(--fg-2)",
          paddingInlineStart: 30,
        }}
      >
        {status}
      </div>
    </div>
  );
}

/** A source that offers no voice yet: what it would offer, what it needs, why, and its one step. */
function LockedRow({
  source,
  reason,
  names,
  pickGone,
  land,
  onUnlock,
}: {
  source: LiveVoiceSource;
  reason: LiveVoiceLock;
  names: string;
  pickGone: boolean;
  land: boolean;
  onUnlock: () => void;
}) {
  const why = whyOf(source, reason);
  const act = unlockWords(source, reason);
  return (
    <div
      data-live-voice-locked={reason}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        paddingInlineStart: 30,
        paddingBlock: 4,
        minWidth: 0,
      }}
    >
      <span style={{ display: "flex", flexDirection: "column", flex: 1, minWidth: 0 }}>
        <span style={{ fontSize: "var(--text-sm)", color: "var(--fg-2)" }}>{names}</span>
        <span style={NOTE_STYLE}>{needOf(source)}</span>
        {why && <span style={{ ...NOTE_STYLE, color: "var(--warn)" }}>{why}</span>}
        {pickGone && (
          <span style={{ ...NOTE_STYLE, color: "var(--warn)" }}>
            {m.settingsLiveVoicePickGone()}
          </span>
        )}
      </span>
      {act && (
        <Button
          variant="secondary"
          size="sm"
          data-live-voice-unlock={source}
          {...(land ? { "data-live-voice-land": "" } : {})}
          onClick={onUnlock}
        >
          {act}
        </Button>
      )}
    </div>
  );
}

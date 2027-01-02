import { usedOn } from "@shared/accountUseOn";
import { formatList, formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  askFirstSite,
  type OwnChromeChange,
  type OwnChromeComputer,
  type OwnChromeComputers,
  type OwnChromeProfile,
  type OwnChromeTabs,
  type OwnChromeView,
  PROFILE_NAME_MAX,
} from "@shared/ownChrome/setting";
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { Button, Input } from "../design";
import { ConsentDialog } from "../design/core/ConsentDialog";
import { Switch } from "../design/core/Switch";
import { useFirstMateName, useHereAs } from "../devices/useFirstMatePlace";
import { plusIcon } from "./ForgeSection";
import { ProjectsPicker, ProjectsTag, usePickerProjects } from "./ProjectsPicker";
import { rowAt } from "./settingSave";
import { useSettingSave } from "./useSettingSave";
import "../accounts/connectChips.css";
import "./forges.css";
import "./integrations.css";

/**
 * The captain's own Chrome as the browser for a computer's tasks
 * (docs/task-browser.md, "The person's own Chrome"; design skill
 * `components/integrations/IntegrationRow`): one box in Settings ›
 * Integrations after Private sites, one group per computer, since each keeps
 * its own choice. Turning it on asks in the consent dialog first; what the
 * switch is narrowed by shows only while it is on.
 */

/** What a computer's controls say, by the place each stands in. */
type Press = (change: OwnChromeChange, control: string) => Promise<boolean>;

const SWITCH = "switch";
/** i18n-exempt: an example address, the same in every language. */
const EXAMPLE_SITE = "harbor-bank.example";

const withProfiles = (
  view: OwnChromeView,
  each: (profile: OwnChromeProfile) => OwnChromeProfile | undefined,
): OwnChromeView => ({
  ...view,
  profiles: (view.profiles ?? []).flatMap((profile) => each(profile) ?? []),
});

/** The view as a press leaves it, where the press alone says so; the rest waits for the computer's answer. */
export function drawnChange(view: OwnChromeView, change: OwnChromeChange): OwnChromeView {
  switch (change.kind) {
    case "on":
      return view;
    case "off": {
      const { link: _link, version: _version, profiles: _in, adding: _adding, ...rest } = view;
      return { ...rest, on: false };
    }
    case "use-on":
      return { ...view, useOn: change.projects };
    case "tabs":
      return { ...view, tabs: change.tabs };
    case "ask-first": {
      const read = askFirstSite(change.site);
      if (!read.ok) return view;
      const others = view.asksFirst.filter((site) => site !== read.site);
      return { ...view, asksFirst: change.ask ? [...others, read.site].sort() : others };
    }
    case "add-profile":
      return { ...view, adding: true };
    case "use-profile":
      return withProfiles(view, (one) => ({
        ...one,
        on: one.id === change.id ? change.on : one.on && !change.on,
      }));
    case "name-profile":
      return withProfiles(view, (one) => {
        if (one.id !== change.id) return one;
        const { name: _name, ...rest } = one;
        return { ...rest, ...(change.name.trim() ? { name: change.name.trim() } : {}) };
      });
    case "remove-profile":
      return withProfiles(view, (one) => (one.id === change.id ? undefined : one));
  }
}

/** The word beside the switch. */
export function ownChromeLabelOf(view: OwnChromeView): string {
  if (view.organization) return m.settingsPolicyHeading();
  if (!view.on) return m.settingsOwnChromeLabelOff();
  switch (view.link) {
    case "connected":
      return m.settingsOwnChromeLabelConnected({ version: view.version?.split(".")[0] ?? "" });
    case "waiting":
      return m.settingsOwnChromeLabelWaiting();
    case "closed":
      return m.settingsOwnChromeLabelClosed();
    default:
      return m.settingsOwnChromeLabelOn();
  }
}

/** One line on what the choice does now, or what keeps it from doing so. */
export function ownChromeStatusOf(
  view: OwnChromeView,
  computer: string,
  names: ReadonlyMap<string, string>,
): string {
  if (view.organization) return m.settingsOwnChromeOrganization();
  if (view.cannot === "no-chrome") return m.settingsOwnChromeNoChrome();
  if (view.cannot === "not-listed") return m.settingsOwnChromeNotListed();
  if (!view.on) return view.left ? m.settingsOwnChromeLeft() : m.settingsOwnChromeOff();
  switch (view.link) {
    case "waiting":
      return m.settingsOwnChromeWaiting();
    case "closed":
      return m.settingsOwnChromeClosed({ computer });
    case "no-extension":
      return m.settingsOwnChromeNoExtension({ computer });
    case "not-trusted":
      return m.settingsOwnChromeNotTrusted();
    case "other-version":
      return m.settingsOwnChromeOtherVersion();
    case "other-profile":
      return m.settingsOwnChromeOtherProfile({ computer });
    case "no-profile":
      return m.settingsOwnChromeNoProfile();
    case "no-key":
      return m.settingsOwnChromeNoKey();
  }
  if (view.useOn) {
    const ticked = [...names].filter(([id]) => usedOn(view.useOn ?? undefined, id));
    return ticked.length === 0
      ? m.settingsOwnChromeProjectsNone()
      : m.settingsOwnChromeProjects({ projects: formatList(ticked.map(([, name]) => name)) });
  }
  const [only, ...more] = view.asksFirst;
  if (!only) return m.settingsOwnChromeAll({ computer });
  return more.length > 0 ? m.settingsOwnChromeAskSome() : m.settingsOwnChromeAskOne({ site: only });
}

/** What the consent says Infinitary cannot hold, which on some computers includes its own key. */
export const ownChromeCannotHoldOf = (view: OwnChromeView) =>
  view.keyOpen
    ? `${m.settingsOwnChromeCannotHoldText()} ${m.settingsOwnChromeCannotHoldKey()}`
    : m.settingsOwnChromeCannotHoldText();

/** Whether the extension is still to be added, so Add to Chrome is offered again. */
const wantsAdding = (view: OwnChromeView) =>
  view.on &&
  (view.link === "waiting" ||
    view.link === "no-extension" ||
    view.link === "not-trusted" ||
    (view.link === "no-profile" && !view.profiles));

function Row({
  name,
  hint,
  children,
  error,
}: {
  name: string;
  hint?: string;
  children?: React.ReactNode;
  error?: string | undefined;
}) {
  return (
    <div className="fm-own-chrome-row">
      <div className="fm-own-chrome-words">
        <span className="fm-own-chrome-name">{name}</span>
        {hint && <span className="fm-own-chrome-hint">{hint}</span>}
        {error && (
          <span role="status" className="fm-private-sites-error" data-own-chrome-error="">
            {error}
          </span>
        )}
      </div>
      {children}
    </div>
  );
}

/** One profile's name, kept as its field is left or Enter is pressed. */
function ProfileName({
  profile,
  shown,
  press,
}: {
  profile: OwnChromeProfile;
  shown: string;
  press: Press;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const keep = () => {
    if (draft !== null && draft.trim() !== (profile.name ?? ""))
      void press({ kind: "name-profile", id: profile.id, name: draft }, "profiles");
    setDraft(null);
  };
  return (
    <Input
      value={draft ?? profile.name ?? ""}
      placeholder={m.settingsOwnChromeProfileNumber({ number: formatNumber(profile.id) })}
      aria-label={m.settingsOwnChromeProfileName({ profile: shown })}
      maxLength={PROFILE_NAME_MAX}
      autoComplete="off"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={keep}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        keep();
      }}
    />
  );
}

/** The Chrome profiles the extension is in: with one that is on there is nothing to choose, so only a way to add another. */
function Profiles({
  view,
  press,
  errorOf,
}: {
  view: OwnChromeView;
  press: Press;
  errorOf: (control: string) => string | undefined;
}) {
  const profiles = view.profiles ?? [];
  if (profiles.length === 0) return null;
  const listed = profiles.length > 1 || profiles.some(({ on }) => !on);
  return (
    <>
      <Row
        name={m.settingsOwnChromeProfiles()}
        hint={
          view.adding
            ? m.settingsOwnChromeProfilesAdding()
            : listed
              ? m.settingsOwnChromeProfilesHint()
              : m.settingsOwnChromeProfilesOne()
        }
        error={errorOf("profiles")}
      >
        <Button
          variant="secondary"
          size="sm"
          data-own-chrome-add-profile=""
          onClick={() => void press({ kind: "add-profile" }, "profiles")}
        >
          {m.settingsOwnChromeProfileAdd()}
        </Button>
      </Row>
      {listed && (
        <ul className="fm-private-sites-list" aria-label={m.settingsOwnChromeProfiles()}>
          {profiles.map((profile) => {
            const shown =
              profile.name ??
              m.settingsOwnChromeProfileNumber({ number: formatNumber(profile.id) });
            return (
              <li
                key={profile.id}
                className="fm-own-chrome-site"
                data-own-chrome-profile={profile.id}
              >
                <span className="fm-own-chrome-profile-name">
                  <ProfileName profile={profile} shown={shown} press={press} />
                </span>
                <Switch
                  checked={profile.on}
                  label={
                    profile.open
                      ? m.settingsOwnChromeProfileOpen()
                      : m.settingsOwnChromeProfileClosed()
                  }
                  labelPosition="before"
                  aria-label={m.settingsOwnChromeProfileUse({ profile: shown })}
                  onChange={(on) =>
                    void press({ kind: "use-profile", id: profile.id, on }, "profiles")
                  }
                />
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label={`${m.settingsWebsiteSignInsRemove()} ${shown}`}
                  onClick={() => void press({ kind: "remove-profile", id: profile.id }, "profiles")}
                >
                  {m.settingsWebsiteSignInsRemove()}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function AsksFirst({
  view,
  press,
  errorOf,
}: {
  view: OwnChromeView;
  press: Press;
  errorOf: (control: string) => string | undefined;
}) {
  const ids = useId();
  const chip = useRef<HTMLButtonElement>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [refused, setRefused] = useState<string | null>(null);
  const wasAdding = useRef(adding);
  useEffect(() => {
    if (wasAdding.current && !adding) chip.current?.focus();
    wasAdding.current = adding;
  }, [adding]);
  const close = () => {
    setAdding(false);
    setDraft("");
    setRefused(null);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const read = askFirstSite(draft);
    if (!read.ok) return setRefused(read.text);
    void press({ kind: "ask-first", site: read.site, ask: true }, "sites");
    close();
  };
  return (
    <>
      <Row
        name={m.settingsOwnChromeAskFirst()}
        {...(view.asksFirst.length === 0 ? { hint: m.settingsOwnChromeAskFirstNone() } : {})}
        error={errorOf("sites")}
      />
      {view.asksFirst.length > 0 && (
        <ul className="fm-private-sites-list" aria-label={m.settingsOwnChromeAskFirst()}>
          {view.asksFirst.map((site) => (
            <li key={site} className="fm-own-chrome-site" data-own-chrome-site={site}>
              <span className="fm-own-chrome-site-name">
                {site}
                <span className="fm-private-sites-suffix"> {m.settingsOwnChromeAsks()}</span>
              </span>
              <Button
                variant="secondary"
                size="sm"
                aria-label={`${m.settingsWebsiteSignInsRemove()} ${site}`}
                onClick={() => void press({ kind: "ask-first", site, ask: false }, "sites")}
              >
                {m.settingsWebsiteSignInsRemove()}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="fm-own-chrome-foot">
        {adding ? (
          <form
            className="fm-private-sites-form"
            data-own-chrome-site-form=""
            aria-label={m.settingsOwnChromeAddSite()}
            onSubmit={submit}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              close();
            }}
          >
            <div className="fm-forges-field">
              <label htmlFor={`${ids}-site`}>{m.settingsOwnChromeAddSite()}</label>
              <Input
                mono
                id={`${ids}-site`}
                value={draft}
                placeholder={EXAMPLE_SITE}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                autoFocus
                aria-invalid={refused ? true : undefined}
                aria-describedby={refused ? `${ids}-refused` : undefined}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setRefused(null);
                }}
              />
            </div>
            {refused && (
              <p id={`${ids}-refused`} role="status" className="fm-private-sites-error">
                {refused}
              </p>
            )}
            <div className="fm-forges-aside-actions">
              <Button type="submit" variant="primary" size="sm" disabled={draft.trim() === ""}>
                {m.dialogAdd()}
              </Button>
              <Button variant="ghost" size="sm" onClick={close}>
                {m.dialogCancel()}
              </Button>
            </div>
          </form>
        ) : (
          <div className="fm-connect-chips">
            <button
              ref={chip}
              type="button"
              className="fm-connect-chip"
              aria-label={m.settingsOwnChromeAddSite()}
              aria-expanded={false}
              data-own-chrome-add-site=""
              onClick={() => setAdding(true)}
            >
              {plusIcon}
              <span>{m.settingsPrivateSitesOpen()}</span>
            </button>
          </div>
        )}
      </div>
    </>
  );
}

export function OwnChromeComputerView({
  view,
  computer,
  projects,
  press,
  errorOf,
  workingOf,
}: {
  view: OwnChromeView;
  /** The computer by name, or "this computer" on its own window. */
  computer: string;
  projects: ReturnType<typeof usePickerProjects>;
  press: Press;
  errorOf: (control: string) => string | undefined;
  workingOf: (control: string) => boolean;
}) {
  const [asking, setAsking] = useState(false);
  const [picking, setPicking] = useState(false);
  const status = ownChromeStatusOf(view, computer, projects.names);
  const off = view.organization === true || (view.cannot !== undefined && !view.on);
  const on = view.on && !view.organization && !view.cannot;
  const busy = workingOf(SWITCH);
  const turnOn = async () => {
    if (await press({ kind: "on" }, SWITCH)) setAsking(false);
  };
  return (
    <>
      <Row
        name={m.settingsOwnChromeUse()}
        hint={m.settingsOwnChromeUseHint({ computer })}
        error={asking ? undefined : errorOf(SWITCH)}
      >
        <Switch
          checked={view.on && !view.organization}
          label={ownChromeLabelOf(view)}
          labelPosition="before"
          aria-label={m.settingsOwnChromeUse()}
          off={off}
          pending={busy && !asking}
          {...(off ? { note: status } : {})}
          onChange={(next) => (next ? setAsking(true) : void press({ kind: "off" }, SWITCH))}
        />
      </Row>
      {on && (
        <>
          <Profiles view={view} press={press} errorOf={errorOf} />
          <Row
            name={m.settingsOwnChromeUseOn()}
            hint={m.settingsOwnChromeUseOnHint()}
            error={errorOf("use-on")}
          >
            <ProjectsTag saved={view.useOn ?? undefined} names={projects.names} />
            <Button
              variant="secondary"
              size="sm"
              data-own-chrome-use-on=""
              aria-expanded={picking}
              aria-label={`${m.settingsOwnChromeUseOn()} ${m.settingsOwnChromeChange()}`}
              onClick={() => setPicking(!picking)}
            >
              {view.useOn ? m.settingsOwnChromeChange() : m.projectsPickerAll()}
            </Button>
          </Row>
          {picking && (
            <div className="fm-own-chrome-picker">
              <ProjectsPicker
                name="own-chrome"
                legend={m.settingsOwnChromeUseOnLegend()}
                projects={projects.offered}
                saved={view.useOn ?? undefined}
                onSave={(chosen) => press({ kind: "use-on", projects: chosen }, "use-on")}
                onClose={() => setPicking(false)}
              />
            </div>
          )}
          <Row name={m.settingsOwnChromeTabs()} error={errorOf("tabs")}>
            <select
              className="fm-own-chrome-select"
              data-own-chrome-tabs=""
              aria-label={m.settingsOwnChromeTabs()}
              value={view.tabs}
              onChange={(event) =>
                void press({ kind: "tabs", tabs: event.target.value as OwnChromeTabs }, "tabs")
              }
            >
              <option value="group">{m.settingsOwnChromeTabsGroup()}</option>
              <option value="window">{m.settingsOwnChromeTabsWindow()}</option>
            </select>
          </Row>
          <AsksFirst view={view} press={press} errorOf={errorOf} />
        </>
      )}
      <div className="fm-own-chrome-status" role="status" data-own-chrome-status="">
        <span>{status}</span>
        {on && wantsAdding(view) && (
          <Button
            variant="secondary"
            size="sm"
            pending={busy}
            data-own-chrome-add-again=""
            onClick={() => void press({ kind: "on" }, SWITCH)}
          >
            {m.settingsOwnChromeAdd()}
          </Button>
        )}
      </div>
      {asking && (
        <ConsentDialog
          title={m.settingsOwnChromeConsent({ computer })}
          facts={[
            [m.settingsOwnChromeReaches(), m.settingsOwnChromeReachesText()],
            [m.settingsOwnChromeChoice(), m.settingsOwnChromeChoiceText()],
            [m.settingsOwnChromeSee(), m.settingsOwnChromeSeeText()],
            [m.settingsOwnChromeCannotHold(), ownChromeCannotHoldOf(view)],
          ]}
          act={m.settingsOwnChromeAdd()}
          acting={busy}
          onAct={() => void turnOn()}
          onClose={() => setAsking(false)}
        >
          {errorOf(SWITCH) && (
            <p role="alert" className="fm-private-sites-error">
              {errorOf(SWITCH)}
            </p>
          )}
        </ConsentDialog>
      )}
    </>
  );
}

/** How often the box reads again: while Chrome is waited for, and while it is on or held off, to follow Chrome and another computer's policy. */
const WAITING_READ_MS = 2_000;
const ON_READ_MS = 10_000;

/** The place of one control of a computer's box; the home's own row has no device id. */
const placeOf = (deviceId: string | undefined, control: string) =>
  rowAt(deviceId ?? "here", control);

export function OwnChromeSection() {
  const ids = useId();
  const here = useHereAs();
  const firstMateName = useFirstMateName();
  const projects = usePickerProjects();
  const { value, refresh, save, error, errors, working } = useSettingSave<OwnChromeComputers>(() =>
    window.infinitary.browser.ownChrome(),
  );
  // The organization's no shows, and goes, as its policy changes.
  useEffect(() => {
    void refresh();
    return window.infinitary.policy.onChange(() => void refresh());
  }, [refresh]);
  const views =
    value?.computers.flatMap(({ view }) => (view?.on || view?.organization ? [view] : [])) ?? [];
  const every =
    views.length === 0
      ? undefined
      : views.some(({ link, adding }) => link === "waiting" || adding)
        ? WAITING_READ_MS
        : ON_READ_MS;
  useEffect(() => {
    if (every === undefined) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, every);
    return () => clearInterval(timer);
  }, [every, refresh]);
  const press = useCallback(
    (deviceId: string | undefined, change: OwnChromeChange, control: string) => {
      const withView = (view: OwnChromeView) => (list: OwnChromeComputers) => ({
        computers: list.computers.map((one) =>
          one.deviceId === deviceId ? { ...one, view } : one,
        ),
      });
      return save(
        async () => {
          const made = await window.infinitary.browser.changeOwnChrome(
            change,
            ...(deviceId ? [{ deviceId }] : []),
          );
          if (!made.ok) throw new Error(made.text);
          const now = await window.infinitary.browser.ownChrome();
          return withView(made.view)(now);
        },
        // Only the computer can say what Add to Chrome comes to.
        change.kind === "on"
          ? undefined
          : (list) => ({
              computers: list.computers.map((one) =>
                one.deviceId === deviceId && one.view
                  ? { ...one, view: drawnChange(one.view, change) }
                  : one,
              ),
            }),
        placeOf(deviceId, control),
      );
    },
    [save],
  );
  const computers = value?.computers ?? [];
  if (computers.length === 0 && !error) return null;
  const nameOf = ({ deviceId, name }: OwnChromeComputer) =>
    deviceId ? (name ?? "") : (firstMateName ?? m.placeThisComputer());
  const headingOf = (one: OwnChromeComputer) =>
    one.deviceId || firstMateName
      ? m.settingsWebsiteSignInsOn({ computer: nameOf(one) })
      : m.settingsWebsiteSignInsOnHere();
  return (
    <section
      aria-labelledby={`${ids}-title`}
      className="fm-forges-box fm-private-sites"
      data-setting="own-chrome"
      data-own-chrome=""
    >
      <div className="fm-private-sites-head">
        <div id={`${ids}-title`} className="fm-integrations-inbox-title">
          {m.settingsOwnChromeTitle()}
        </div>
        <p className="fm-integrations-door-lead">{m.settingsOwnChromeLead()}</p>
        {error && (
          <p role="status" className="fm-private-sites-error">
            {here(error)}
          </p>
        )}
      </div>
      {computers.map((one) => (
        <section
          key={one.deviceId ?? "here"}
          aria-label={headingOf(one)}
          className="fm-forges-group"
          data-own-chrome-computer={one.deviceId ?? "here"}
        >
          <div className="fm-own-chrome-computer">{headingOf(one)}</div>
          {one.view ? (
            <OwnChromeComputerView
              view={one.view}
              computer={nameOf(one)}
              projects={projects}
              press={(change, control) => press(one.deviceId, change, control)}
              errorOf={(control) => {
                const said = errors?.[placeOf(one.deviceId, control)];
                return said && (one.deviceId ? said : here(said));
              }}
              workingOf={(control) => working?.includes(placeOf(one.deviceId, control)) === true}
            />
          ) : (
            <p className="fm-own-chrome-status">
              {one.unread === "older"
                ? m.settingsOwnChromeOlder({ computer: nameOf(one) })
                : m.settingsOwnChromeUnreachable({ computer: nameOf(one) })}
            </p>
          )}
        </section>
      ))}
    </section>
  );
}

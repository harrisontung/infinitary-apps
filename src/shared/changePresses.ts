import { PASTED_TEXT_NAME, type SentFile } from "./attachments";
import type { CardMessage } from "./cards";
import type { CardIntent } from "./intents";
import type { InvokeChannel, InvokeRequest, ViewInvokeChannel } from "./ipc";
import { base64Bytes, isTurnReferencedFile } from "./pictureSets";

/** What a reply's line shows; `pictures` alone, since the first mate's computer names each picture it kept. */
export type ReplyLine = Pick<CardMessage, "text" | "notes" | "answers" | "files"> & {
  pictures?: true;
};

/** A reply under a card, by the line it joins the thread with. */
export type ReplyPress = { kind: "reply"; card: string; line: ReplyLine };

function replyLine(reply: InvokeRequest<"inf:cards:reply">[1]): ReplyLine {
  if (typeof reply === "string") return { text: reply };
  const files: SentFile[] = [
    ...(reply.files ?? []).map(({ text, name }) => ({
      name: name ?? PASTED_TEXT_NAME,
      bytes: new TextEncoder().encode(text).length,
      ...(name ? {} : { pasted: true as const }),
    })),
    ...(reply.attachedFiles ?? []).map((file) => ({
      name: file.name,
      bytes: isTurnReferencedFile(file) ? file.bytes : base64Bytes(file.data),
    })),
  ];
  return {
    text: reply.text ?? "",
    ...(reply.notes?.length ? { notes: reply.notes } : {}),
    ...(reply.answers?.length ? { answers: reply.answers } : {}),
    ...(files.length ? { files } : {}),
    ...(reply.images?.length ? { pictures: true } : {}),
  };
}

/**
 * What a press changes, as its request alone says it: the window fills in the
 * lifecycle and offer of the card it drew (src/renderer/src/app/pressLedger.ts).
 * `action` is the choice's button, and `corner` marks the card's minus, whose
 * close the card's own corner turns into a put aside.
 */
export type ChangePress = (CardIntent & { action?: string; corner?: true }) | ReplyPress;

/**
 * How a change request ended: the first mate's computer took it, refused it
 * (with nothing changed), or went out of reach before its answer came, so
 * whether it made the change is not known.
 */
export type ChangeOutcome = "accepted" | "refused" | "lost";

/** What the page hears of each change request it makes (primitives/predicted-changes.md). */
export type ChangeEvent =
  /** Told before the request leaves; `press` is what the window draws at once, when its class draws anything. */
  | { phase: "sent"; id: number; channel: InvokeChannel; press?: ChangePress }
  /** Told before the request's own caller hears its answer. */
  | { phase: "settled"; id: number; channel: InvokeChannel; outcome: ChangeOutcome };

/** How a window shows one change request from its press until the first mate's computer has it. */
export type PressClass<C extends ViewInvokeChannel = ViewInvokeChannel> =
  /** Drawn at the press as the change done, by the intent table's fold and evidence (./intents.ts). */
  | { shows: "at-press"; press: (...args: InvokeRequest<C>) => ChangePress | undefined }
  /** Only the first mate's computer can say what comes of it, so its control reads as working, within a frame. */
  | { shows: "working"; why: string }
  /** The person changed nothing they are looking at. */
  | { shows: "nothing"; why: string };

/**
 * Every change request a window can send, by its channel, with how the window
 * shows it (primitives/predicted-changes.md). A request that joins the contract
 * joins this table or the check refuses it (`unclassedChanges`,
 * changePresses.test.ts); one not yet moved onto the press ledger is named in
 * `NOT_YET_MOVED` instead.
 */
// i18n-exempt: each reason is read by the table's check and its readers, never shown
export const CHANGE_PRESSES: { [C in ViewInvokeChannel]?: PressClass<C> } = {
  "inf:cards:act": {
    shows: "at-press",
    press: (card, action) => ({ kind: "choose", card, action }),
  },
  "inf:cards:minimize": {
    shows: "at-press",
    press: (card, aside) => ({ kind: aside ? "putAside" : "bringBack", card }),
  },
  "inf:cards:close": {
    shows: "at-press",
    press: (card) => ({ kind: "close", card, corner: true }),
  },
  "inf:cards:note-done": { shows: "at-press", press: (card) => ({ kind: "close", card }) },
  "inf:cards:seen-update": {
    shows: "at-press",
    press: (card, lifecycle, update) => ({ kind: "seen", card, lifecycle, update }),
  },
  "inf:cards:reply": {
    shows: "at-press",
    press: (card, words) => ({ kind: "reply", card, line: replyLine(words) }),
  },
  "inf:cards:seen": {
    shows: "nothing",
    why: "An older first mate's sighting of an offer, which no window draws",
  },
  "inf:cards:draft": {
    shows: "nothing",
    why: "The unsent words and picks already stand in the card's own fields",
  },
  "inf:cards:show": {
    shows: "nothing",
    why: "An open: the card it brings forward is the first mate's computer's to say",
  },
  "inf:cards:show-past": {
    shows: "nothing",
    why: "An open: a closed card is read before it can be drawn",
  },
  "inf:cards:open-page": {
    shows: "nothing",
    why: "An open: the task's browser says whether it takes the page",
  },
};

/**
 * The change requests whose presses still wait for their answer, by name: the
 * messages, tasks, Settings and the rest move onto the ledger after the cards.
 * A request leaves this list as it joins `CHANGE_PRESSES`, and none joins it.
 */
export const NOT_YET_MOVED: ReadonlySet<ViewInvokeChannel> = new Set<ViewInvokeChannel>([
  "inf:converse",
  "inf:conversation:take-back",
  "inf:firstmate:interrupt",
  "inf:firstmate:try-again",
  "inf:task:abort",
  "inf:task:delete",
  "inf:task:steer",
  "inf:task:interrupt",
  "inf:task:run",
  "inf:task:close-done",
  "inf:task:pin",
  "inf:task:tags",
  "inf:task:move",
  "inf:task:switch-model",
  "inf:task:switch-effort",
  "inf:repos:setup",
  "inf:repos:remove",
  "inf:repos:move",
  "inf:repos:configure",
  "inf:repos:apply-file-settings",
  "inf:repos:batch-answer",
  "inf:repos:batch-control",
  "inf:repos:folder:set",
  "inf:devices:invite",
  "inf:devices:add",
  "inf:devices:update",
  "inf:home-move:start",
  "inf:home-move:cancel",
  "inf:home-move:start-here",
  "inf:home-move:look-for-space",
  "inf:standby:name",
  "inf:standby:keep-secrets",
  "inf:standby:keep-home",
  "inf:standby:other-home",
  "inf:devices:rename",
  "inf:devices:set-ability",
  "inf:devices:set-scheduler",
  "inf:devices:set-hours",
  "inf:devices:tailscale:set",
  "inf:devices:tailscale:logout",
  "inf:devices:remove",
  "inf:devices:push",
  "inf:devices:fold",
  "inf:devices:carry-on",
  "inf:devices:keep",
  "inf:devices:update-later",
  "inf:devices:restart",
  "inf:devices:try-again",
  "inf:view:answer",
  "inf:devices:work-setup",
  "inf:devices:fix-work",
  "inf:devices:app-follow",
  "inf:devices:update-app",
  "inf:devices:change-address",
  "inf:devices:stop",
  "inf:devices:stop-command",
  "inf:devices:address:set",
  "inf:devices:added-address:add",
  "inf:devices:added-address:remove",
  "inf:devices:runs-on",
  "inf:devices:sign-in",
  "inf:devices:sign-in:answer",
  "inf:devices:sign-in:cancel",
  "inf:devices:sign-out",
  "inf:devices:forge-sign-in",
  "inf:devices:forge-sign-in-cli",
  "inf:devices:forge-sign-in-key",
  "inf:devices:forge-sign-in-browser",
  "inf:devices:forge-sign-out",
  "inf:devices:custom:connect",
  "inf:devices:custom:check",
  "inf:devices:custom:discover",
  "inf:devices:custom:cancel",
  "inf:devices:custom:save",
  "inf:devices:custom:recheck",
  "inf:browsers:invite",
  "inf:browsers:stop",
  "inf:browsers:remove",
  "inf:browsers:tailscale-certificate",
  "inf:browsers:frame-mount",
  "inf:browsers:frame-unmount",
  "inf:browsers:push-key",
  "inf:browsers:push",
  "inf:card-links:create",
  "inf:card-links:update",
  "inf:card-links:end",
  "inf:card-links:show-decision",
  "inf:card-links:post-switch",
  "inf:card-link-input:remove",
  "inf:auth:install-client",
  "inf:auth:prompt-reply",
  "inf:auth:cancel",
  "inf:accounts:custom:connect",
  "inf:accounts:custom:prepare",
  "inf:accounts:custom:check",
  "inf:accounts:custom:discover",
  "inf:accounts:custom:cancel",
  "inf:accounts:custom:save",
  "inf:accounts:custom:recheck",
  "inf:accounts:custom:file:set",
  "inf:accounts:add",
  "inf:accounts:sign-in",
  "inf:accounts:remove",
  "inf:accounts:rename",
  "inf:accounts:set-enabled",
  "inf:accounts:keep-going",
  "inf:accounts:allowance-reader",
  "inf:accounts:budget",
  "inf:accounts:allowance-reader-check",
  "inf:accounts:use-on",
  "inf:accounts:use-saved-reset",
  "inf:accounts:use-saved-resets",
  "inf:accounts:pin",
  "inf:forges:sign-in",
  "inf:forges:sign-in-browser",
  "inf:forges:sign-in-key",
  "inf:forges:sign-in-cli",
  "inf:forges:cancel",
  "inf:forges:commit-identity",
  "inf:forges:sign-out",
  "inf:integrations:configure",
  "inf:integrations:rule",
  "inf:integrations:group-rule",
  "inf:integrations:forget-place",
  "inf:integrations:remove",
  "inf:integrations:check",
  "inf:integrations:secret",
  "inf:integrations:client",
  "inf:integrations:other-account",
  "inf:integrations:discord",
  "inf:integrations:add",
  "inf:integrations:sign-in-again",
  "inf:integrations:sign-in-page",
  "inf:integrations:sign-in",
  "inf:integrations:sign-in-return",
  "inf:integrations:sign-in-cancel",
  "inf:integrations:inbox-link",
  "inf:settings:firstmate-account:set",
  "inf:quota:refresh",
  "inf:quota:opened",
  "inf:models:check",
  "inf:settings:routing:set",
  "inf:settings:firstmate-model:set",
  "inf:settings:local-orchestrator:set",
  "inf:models:slots:set",
  "inf:models:speed:set",
  "inf:models:reasoning:set",
  "inf:models:reasoning:persistent:set",
  "inf:models:slots:reset",
  "inf:admin-step:home",
  "inf:settings:decisions:set",
  "inf:decisions:key:set",
  "inf:decisions:key:remove",
  "inf:decisions:use:set",
  "inf:home-update:install",
  "inf:home-update:later",
  "inf:home-update:check",
  "inf:home-update:channel",
  "inf:star:opened",
  "inf:home-login:set",
  "inf:home-reset:start",
  "inf:retention:purge",
  "inf:retention:delete-outside",
  "inf:retention:kept-files:set",
  "inf:retention:kept-files:remove",
  "inf:retention:set-aside:remove",
  "inf:settings:live-voice:set",
  "inf:settings:live-voice:style",
  "inf:live-voice:sample",
  "inf:live-voice:key:set",
  "inf:live-voice:key:remove",
  "inf:call:start",
  "inf:call:audio",
  "inf:call:card",
  "inf:call:output",
  "inf:call:moved",
  "inf:call:end",
  "inf:knowledge:direction:set",
  "inf:tasks:opened",
  "inf:browser:size",
  "inf:window:front",
  "inf:window:someone-here",
  "inf:browser:input",
  "inf:browser:stop",
  "inf:browser:reopen",
  "inf:browser:take",
  "inf:browser:ask",
  "inf:browser:return",
  "inf:browser:sign-ins:automatic",
  "inf:browser:sign-ins:remove",
  "inf:browser:sign-ins:remove-all",
  "inf:browser:private-sites:add",
  "inf:browser:private-sites:remove",
  "inf:projects:rename",
  "inf:projects:tags",
  "inf:projects:suggest-tags",
  "inf:projects:tag-check",
  "inf:settings:own-list:remove",
  "inf:settings:own-list:join",
  "inf:settings:crew-grouping:set",
  "inf:settings:panels:set",
  "inf:settings:sharing:set",
  "inf:settings:sharing:viewed",
  "inf:settings:sharing:ask",
  "inf:settings:sharing:phone",
  "inf:settings:sharing:report",
  "inf:settings:runbooks:copy",
  "inf:settings:runbooks:set",
  "inf:settings:runbooks:apply",
  "inf:settings:project-panels:set",
  "inf:settings:project-panels:apply",
  "inf:settings:runbooks:remove",
  "inf:settings:added-panels:remove",
  "inf:settings:added:update",
  "inf:settings:added:turn-on",
  "inf:settings:share",
  "inf:settings:listings:add",
  "inf:settings:crew-actions:set",
  "inf:settings:hooks:change",
  "inf:settings:summary-point:set",
  "inf:settings:web-search:set",
  "inf:settings:image-generation:set",
  "inf:settings:video-generation:set",
  "inf:settings:web-search:add",
  "inf:settings:web-search:remove",
  "inf:settings:personal-resources:set",
  "inf:settings:cost-limit:set",
  "inf:settings:usage-connection:save",
  "inf:settings:usage-connection:remove",
  "inf:settings:notifications:set",
  "inf:secrets:enroll",
  "inf:secrets:enroll-confirm",
  "inf:secrets:decide",
  "inf:secrets:keep",
  "inf:secrets:bring",
  "inf:secrets:entry",
  "inf:secrets:paired-copy",
  "inf:secrets:action",
  "inf:app:first-run:crew-word",
  "inf:automation:save",
  "inf:automation:apply",
  "inf:automation:state",
  "inf:automation:notes-save",
  "inf:automation:pause-all",
  "inf:automation:delete",
  "inf:automation:kept-check",
  "inf:automation:kept-remove",
  "inf:automation:kept-forget",
  "inf:plugins:fetch",
  "inf:plugins:personal:mounts",
  "inf:plugins:invoke",
  "inf:plugins:db",
  "inf:plugins:retry",
  "inf:plugins:update",
  "inf:plugins:allow",
  "inf:plugins:remove",
  "inf:plugins:ask-firstmate",
  "inf:plugins:pressed",
  "inf:plugins:integrations",
  "inf:plugins:settings:change",
  "inf:plugins:ask-again",
]);

/**
 * What is wrong with the table, by channel: a change request with no class and
 * no place on the not-yet-moved list, one that has both, and a line for a
 * request that is gone or changes nothing.
 */
export function unclassedChanges(
  changing: readonly string[],
  classed: readonly string[],
  waiting: ReadonlySet<string>,
): string[] {
  const has = new Set(classed);
  return [
    ...changing.filter((channel) => has.has(channel) === waiting.has(channel)),
    ...[...has, ...waiting].filter((channel) => !changing.includes(channel)),
  ];
}

/** The press a request makes, when its class draws one. */
export function pressOf(channel: string, args: readonly unknown[]): ChangePress | undefined {
  const row = CHANGE_PRESSES[channel as ViewInvokeChannel] as PressClass | undefined;
  if (row?.shows !== "at-press") return undefined;
  return (row.press as (...args: readonly unknown[]) => ChangePress | undefined)(...args);
}

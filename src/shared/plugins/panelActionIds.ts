/**
 * The action ids a panel's frame asks its host through (`inf.action`), shared by every host that answers one: the
 * desktop window (`framePanelActions`, src/renderer/src/plugins/panelActions.ts) and the phone's panel page
 * (ios/Infinitary/CardRuntime/panelHost.ts). Names and the checks of their values only, so a host imports them
 * without the window's own code.
 */
import { z } from "zod";
import { PANEL_DRAFT_MAX } from "../personal/contracts";

/** The ids a panel's or a card's frame raises its cards through (docs/ui-plugins.md, "A panel's cards"). */
export const PANEL_CARD_ACTIONS = ["cards.emit", "cards.close", "cards.open"] as const;

/** A card's own page also keeps its place (`card.keep`). */
export const PANEL_CARD_VIEW_ACTIONS = [...PANEL_CARD_ACTIONS, "card.keep"] as const;

/**
 * Says which task a page rests on, long enough that a press on it may come
 * next (`frameRealm/rowRest.ts`). The runtime sends it; it is no call a
 * panel makes.
 */
export const PANEL_REST_ACTION = "point.restTask";

/**
 * What it says: the task, how the page came to rest on it and whether a
 * person just moved, pressed or typed there, or null once it rests on none.
 */
export const panelRestSchema = z
  .strictObject({
    taskId: z.string().min(1).max(64),
    by: z.enum(["pointer", "key", "press"]),
    byHand: z.boolean(),
  })
  .nullable();
export type PanelRest = z.infer<typeof panelRestSchema>;

/** The ids a panel's or a card's frame points through, for a panel that reads the board. */
export const PANEL_POINT_ACTIONS = [
  "point.openTask",
  "point.openRecord",
  "point.peekTask",
  PANEL_REST_ACTION,
  "point.showCard",
  "point.aim",
  "point.focusProject",
] as const;

/**
 * The two pointings every panel's page has, whatever it reads: starting the captain's next message (`point.draft`)
 * and opening a Settings section (`point.openSettings`).
 */
export const PANEL_DRAFT_ACTION = "point.draft";
export const PANEL_OPEN_SETTINGS_ACTION = "point.openSettings";

/** The words `point.draft` takes: one line, not blank, at most `PANEL_DRAFT_MAX` characters. */
export const panelDraftSchema = z
  .string()
  .max(PANEL_DRAFT_MAX)
  .refine((text) => text.trim().length > 0 && !/[\r\n]/.test(text));

/** A feed reader's rest, independent of task-board pointing. */
export const PANEL_LINE_PEEK_ACTION = "point.peekLine";

/**
 * A mouse click on one of the page's controls marked with one of its own commands (`data-key-command`, which
 * `PanelProps.keys` carries), so the window shows that command's key reminder (docs/keyboard.md, "The key reminder").
 */
export const PANEL_KEY_CLICK_ACTION = "keys.clicked";

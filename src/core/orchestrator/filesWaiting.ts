import type { WaitingElsewhere, WaitingPage } from "@shared/filesWaiting";
import type { BrowserViewer } from "../browser/browserViews";
import type { AppDatabase } from "../storage/db";

/**
 * What waits in the cards' reply fields on every screen that said so
 * (docs/card-authoring.md, "Files that wait elsewhere"), as parts of the
 * drafts `CardDrafts` owns: one row per card and device in `card_drafts`,
 * named for the device, holding its pages' counts. Only `CardDrafts` makes
 * one of these.
 *
 * A device's newest list replaces all it said before: a computer's program
 * says every window's in one list on one connection, and a browser one list
 * for each open tab. A device that drops keeps what it said last, with the
 * time, until it says a new list, its card closes or it leaves Settings →
 * Devices. The first mate's own computer keeps nothing past its window's
 * connection or a restart, since its files went with the window.
 */

/** Who the first mate knows a device or a browser as; undefined once it is on no list. */
export type WaitingDevices = {
  own: () => string;
  known: (id: string) => { name: string; lastSeen?: number | undefined } | undefined;
  now?: () => number;
};

/** The parts here, which no other reader of a card's draft rows takes for something the captain entered. */
export const WAITING = "waiting:";
/** The first mate's own computer, which has no id among the paired ones. */
const OWN = "";

type Counts = { page: string; pictures: number; files: number };
/** One device's row: its pages' counts, and when it said them or was last heard with them. */
type Held = { at: number; pages: Counts[] };
type Row = { card_id: string; part: string; value_json: string };

export class FilesWaitingAtHome {
  /** Each connection's newest list; a device is in reach here while one of its connections said one. */
  private readonly lists = new Map<
    BrowserViewer,
    { device: string; pages: readonly WaitingPage[] }
  >();
  /** What the windows were last told of each card: its opening and what waits for it. */
  private readonly told = new Map<string, string>();
  private readonly now: () => number;

  constructor(
    private readonly db: AppDatabase,
    private readonly devices: WaitingDevices,
    /** Tells every window the card's draft as it now stands. */
    private readonly push: (cardId: string) => void,
  ) {
    this.now = devices.now ?? Date.now;
  }

  /** A connection said everything that waits on its pages. */
  hear(viewer: BrowserViewer, pages: readonly WaitingPage[]): void {
    const device = viewer.device ?? OWN;
    if (!this.lists.has(viewer)) viewer.onGone(() => this.gone(viewer));
    // A computer runs one program, so its new connection's list replaces one left half open.
    if (viewer.browser === undefined)
      for (const [other, said] of this.lists)
        if (other !== viewer && said.device === device) this.lists.delete(other);
    this.lists.set(viewer, { device, pages });
    this.keep(device);
  }

  /** The first mate started: its own computer's windows start with it, with nothing waiting in them. */
  started(): void {
    for (const row of this.rowsOf(OWN)) this.remove(row);
    // A window reads what an earlier run kept, so it hears when that goes, whatever it read.
    for (const cardId of this.cards()) this.told.set(cardId, "");
  }

  /** A device or browser joined, left the list or was renamed. */
  devicesChanged(): void {
    // The browsers' list can be read after the record closed.
    if (!this.db.open) return;
    const cards = new Set<string>();
    for (const row of this.rows()) {
      cards.add(row.card_id);
      const device = deviceIn(row);
      if (device !== OWN && !this.devices.known(device)) this.remove(row);
    }
    for (const cardId of cards) this.tell(cardId);
  }

  /** The cards something waits for. */
  cards(): string[] {
    return [...new Set(this.rows().map((row) => row.card_id))];
  }

  /** What waits for a card, by page, the first mate's own computer first. */
  of(cardId: string): WaitingElsewhere[] {
    return this.rows(cardId).flatMap((row) => {
      const device = deviceIn(row);
      const known = device === OWN ? { name: this.devices.own() } : this.devices.known(device);
      if (!known) return [];
      const { at, pages } = JSON.parse(row.value_json) as Held;
      const heardAt = this.inReach(device)
        ? {}
        : { heardAt: Math.max(at, ("lastSeen" in known && known.lastSeen) || 0) };
      return pages.map(({ page, pictures, files }) => ({
        page,
        device: device === OWN ? null : device,
        name: known.name,
        pictures,
        files,
        ...heardAt,
      }));
    });
  }

  /**
   * Notes what a draft going to every window says of a card, and gives the
   * part it goes with: empty in the one that takes the lines back.
   */
  telling(
    cardId: string,
    lifecycle: string | undefined,
    waiting: WaitingElsewhere[],
  ): WaitingElsewhere[] | undefined {
    if (waiting.length > 0) {
      this.told.set(cardId, toldAs(lifecycle, waiting));
      return waiting;
    }
    return this.told.delete(cardId) ? [] : undefined;
  }

  /** Whether the windows were last told that something waits for this card. */
  wasTold(cardId: string): boolean {
    return this.told.has(cardId);
  }

  private tell(cardId: string, anew = false): void {
    const waiting = this.of(cardId);
    const before = this.told.get(cardId);
    const now = waiting.length > 0 ? toldAs(this.lifecycle(cardId), waiting) : undefined;
    if (now !== before || anew) this.push(cardId);
  }

  /** The connection dropped: what it said is from now on what it said last. */
  private gone(viewer: BrowserViewer): void {
    const said = this.lists.get(viewer);
    this.lists.delete(viewer);
    // The last windows can go after the record closed.
    if (!said || !this.db.open) return;
    if (this.inReach(said.device)) {
      this.keep(said.device);
      return;
    }
    const rows = this.rowsOf(said.device);
    for (const row of rows) {
      if (said.device === OWN) this.remove(row);
      else
        this.put(row.card_id, row.part, {
          ...(JSON.parse(row.value_json) as Held),
          at: this.now(),
        });
    }
    for (const row of rows) this.tell(row.card_id);
  }

  /** Writes a device's rows as its connections' lists now say them, for the cards that are up. */
  private keep(device: string): void {
    const part = WAITING + device;
    const cards = new Map<string, Counts[]>();
    for (const said of this.lists.values()) {
      if (said.device !== device) continue;
      for (const { page, cards: waiting } of said.pages)
        for (const { card, pictures, files } of waiting)
          if (pictures + files > 0)
            cards.set(card, [...(cards.get(card) ?? []), { page, pictures, files }]);
    }
    const held = new Set<string>();
    const anew = new Set<string>();
    this.db.transaction(() => {
      for (const row of this.rowsOf(device)) {
        held.add(row.card_id);
        if (!cards.has(row.card_id)) this.remove(row);
      }
      for (const [cardId, pages] of cards) {
        if (!this.up(cardId)) continue;
        if (!held.has(cardId)) anew.add(cardId);
        this.put(cardId, part, { at: this.now(), pages });
      }
    })();
    for (const cardId of new Set([...held, ...anew])) this.tell(cardId, anew.has(cardId));
  }

  private inReach(device: string): boolean {
    for (const said of this.lists.values()) if (said.device === device) return true;
    return false;
  }

  /** Whether the card is open, or ended and still up. */
  private up(cardId: string): boolean {
    return (
      this.db
        .prepare<[string], { id: string }>(
          // i18n-exempt: SQL, never shown
          "SELECT id FROM cards WHERE id = ? AND (resolved_at IS NULL OR ended_json IS NOT NULL)",
        )
        .get(cardId) !== undefined
    );
  }

  private lifecycle(cardId: string): string | undefined {
    return (
      this.db
        .prepare<[string], { id: string | null }>(
          // i18n-exempt: SQL, never shown
          "SELECT lifecycle_id AS id FROM cards WHERE id = ?",
        )
        .get(cardId)?.id ?? undefined
    );
  }

  /** One card's rows come by the table's key: every read of a draft asks for them. */
  private rows(cardId?: string): Row[] {
    return this.db
      .prepare<string[], Row>(
        // i18n-exempt: SQL, never shown
        `SELECT card_id, part, value_json FROM card_drafts
         WHERE ${cardId === undefined ? "" : "card_id = ? AND "}part LIKE '${WAITING}%'
         ORDER BY card_id, part`,
      )
      .all(...(cardId === undefined ? [] : [cardId]));
  }

  private rowsOf(device: string): Row[] {
    return this.rows().filter((row) => deviceIn(row) === device);
  }

  private put(cardId: string, part: string, held: Held): void {
    this.db
      .prepare<[string, string, string]>(
        // i18n-exempt: SQL, never shown
        `INSERT INTO card_drafts (card_id, part, value_json, revision) VALUES (?, ?, ?, 0)
         ON CONFLICT(card_id, part) DO UPDATE SET value_json = excluded.value_json`,
      )
      .run(cardId, part, JSON.stringify(held));
  }

  private remove(row: Row): void {
    this.db
      // i18n-exempt: SQL, never shown
      .prepare<[string, string]>("DELETE FROM card_drafts WHERE card_id = ? AND part = ?")
      .run(row.card_id, row.part);
  }
}

const deviceIn = (row: Row) => row.part.slice(WAITING.length);
const toldAs = (lifecycle: string | undefined, waiting: WaitingElsewhere[]) =>
  JSON.stringify([lifecycle ?? null, waiting]);

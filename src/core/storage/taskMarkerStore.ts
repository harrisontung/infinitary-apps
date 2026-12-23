import type { AppDatabase } from "./db";
import { prepared } from "./statements";

/**
 * The markers each task carries (docs/task-record.md, "A task's markers"),
 * one `task_markers` row per task and marker with who set it. Written only
 * through `TaskService`, whose writer holds this store. A marker is a whole
 * string the app stores and matches; it never splits or reads one. A task's
 * rows go with it through the table's `ON DELETE CASCADE`, so no delete here
 * keeps them in step.
 */

export type MarkerSetter = "firstmate" | "crewmate";

/** A find by one whole marker, or by every marker that starts with a prefix. */
export type MarkerMatch = { marker: string } | { prefix: string };

/** A marker a task is found by, and the id of the task it came from when that is another. */
export type CarriedMarker = { marker: string; fromId?: string };

/**
 * One past the last character a marker may hold (`markerRefusal` keeps
 * them to printable ASCII), so every marker starting with a prefix sorts
 * at or after the prefix and before the prefix with this appended, and a
 * prefix find seeks the marker index between the two.
 */
const PAST_LAST = "\x7f";

/**
 * Every task a marker finds, with the marker and the task that carries it:
 * a task carrying it itself, and the task a closed task's `replaced-by` link
 * names, through chains of closed tasks. The task ids a find keeps are
 * those that carry it into the end of each link; `UNION` drops a row met
 * twice, so a loop of links ends.
 */
function carriedSql(match: MarkerMatch): { sql: string; params: string[] } {
  const prefix = "prefix" in match;
  return {
    // i18n-exempt: SQL, never shown to a person
    sql: `WITH RECURSIVE carried(task_id, marker, from_id) AS (
      SELECT task_id, marker, task_id FROM task_markers
      WHERE ${prefix ? "marker >= ? AND marker < ?" : "marker = ?"}
      UNION
      SELECT l.to_id, c.marker, c.from_id FROM carried c
      JOIN tasks s ON s.id = c.task_id AND s.status IN ('done', 'dropped')
      JOIN task_links l ON l.from_id = c.task_id AND l.type = 'replaced-by'
    )`,
    params: prefix ? [match.prefix, `${match.prefix}${PAST_LAST}`] : [match.marker],
  };
}

/**
 * The selection's clause for tasks a marker finds (`selectTasks`), with its
 * parameters, so the list and each row's matching markers read one rule.
 */
export function markerSelectionClause(match: MarkerMatch): { sql: string; params: string[] } {
  const carried = carriedSql(match);
  return {
    // i18n-exempt: SQL, never shown to a person
    sql: `id IN (${carried.sql} SELECT task_id FROM carried)`,
    params: carried.params,
  };
}

type Row = { task_id: string; marker: string; set_by: MarkerSetter; at: number };

export class TaskMarkerStore {
  private present: boolean | undefined;
  constructor(private readonly db: AppDatabase) {}

  /** A record opened at an older version has no markers table and reads none. */
  exists(): boolean {
    this.present ??=
      this.db
        // i18n-exempt: SQL, never shown to a person
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'task_markers'")
        .get() !== undefined;
    return this.present;
  }

  /** A task's own markers, in code point order. */
  of(taskId: string): string[] {
    if (!this.exists()) return [];
    return (
      prepared(
        this.db,
        // i18n-exempt: SQL, never shown to a person
        "SELECT marker FROM task_markers WHERE task_id = ? ORDER BY marker",
      ).all(taskId) as Pick<Row, "marker">[]
    ).map((row) => row.marker);
  }

  /**
   * The markers that find each of these tasks under `match`, by task id:
   * each its own first, then those carried in, each naming the task it
   * came from, in marker order.
   */
  carriedInto(taskIds: readonly string[], match: MarkerMatch): Map<string, CarriedMarker[]> {
    const found = new Map<string, CarriedMarker[]>();
    if (!this.exists() || taskIds.length === 0) return found;
    const carried = carriedSql(match);
    const rows = prepared(
      this.db,
      // i18n-exempt: SQL, never shown to a person
      `${carried.sql} SELECT task_id, marker, from_id FROM carried
       WHERE task_id IN (SELECT value FROM json_each(?))
       ORDER BY task_id, from_id <> task_id, marker, from_id`,
    ).all(...carried.params, JSON.stringify(taskIds)) as {
      task_id: string;
      marker: string;
      from_id: string;
    }[];
    for (const row of rows) {
      const list = found.get(row.task_id) ?? [];
      list.push(
        row.from_id === row.task_id
          ? { marker: row.marker }
          : { marker: row.marker, fromId: row.from_id },
      );
      found.set(row.task_id, list);
    }
    return found;
  }

  add(taskId: string, marker: string, by: MarkerSetter, at: number): void {
    prepared(
      this.db,
      // i18n-exempt: SQL, never shown to a person
      "INSERT INTO task_markers (task_id, marker, set_by, at) VALUES (?, ?, ?, ?) ON CONFLICT (task_id, marker) DO NOTHING",
    ).run(taskId, marker, by, at);
  }

  remove(taskId: string, marker: string): void {
    prepared(
      this.db,
      // i18n-exempt: SQL, never shown to a person
      "DELETE FROM task_markers WHERE task_id = ? AND marker = ?",
    ).run(taskId, marker);
  }
}

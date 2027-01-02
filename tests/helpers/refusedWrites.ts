import Database from "better-sqlite3";
import type { AppDatabase } from "../../src/core/storage/db";

type Statement = Database.Statement<unknown[]>;

/**
 * Refuses chosen commits of one database as SQLite does on a full disk: a
 * commit that holds a write, or a write outside a transaction, is rolled back
 * and throws SQLITE_FULL. Reads go on. `arm(from, to)` counts commits from 1.
 */
export function refuseWrites(db: AppDatabase) {
  const proto = Object.getPrototypeOf(db.prepare("SELECT 1")) as Record<
    "run" | "get" | "all",
    (this: Statement, ...given: unknown[]) => unknown
  >;
  const real = { run: proto.run, get: proto.get, all: proto.all };
  let window = { from: 0, to: -1 };
  let wrote = false;
  const seen = { commits: 0, refused: 0 };
  for (const method of ["run", "get", "all"] as const) {
    proto[method] = function (this: Statement, ...given: unknown[]) {
      const call = () => real[method].apply(this, given);
      if (this.database !== (db as unknown)) return call();
      const sql = this.source.trim();
      const commit = /^COMMIT/i.test(sql);
      if (/^BEGIN/i.test(sql)) wrote = false;
      const inside = db.inTransaction;
      if (!this.readonly && inside && !commit) wrote = true;
      const alone =
        !this.readonly && !inside && !/^(BEGIN|ROLLBACK|SAVEPOINT|RELEASE|COMMIT)/i.test(sql);
      if ((commit && wrote) || alone) {
        seen.commits += 1;
        if (seen.commits >= window.from && seen.commits <= window.to) {
          seen.refused += 1;
          if (commit) db.exec("ROLLBACK");
          throw new Database.SqliteError("database or disk is full", "SQLITE_FULL");
        }
      }
      return call();
    };
  }
  return {
    seen,
    /** Counts from here, refusing the commits numbered `from` to `to`; with neither, only counts. */
    arm(from = 0, to = -1) {
      window = { from, to };
      Object.assign(seen, { commits: 0, refused: 0 });
    },
    /** The disk takes every write again. */
    clear() {
      window = { from: 0, to: -1 };
    },
    restore() {
      Object.assign(proto, real);
    },
  };
}

import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { isGone } from "../files/gone";
import { DATABASE_SIDECARS } from "../files/heldTogether";

/**
 * Whether a file is a database by its name or the files SQLite keeps beside
 * it, without opening it: a plain read of a database file in a process that
 * holds it would drop SQLite's locks there.
 */
export function looksLikeDatabase(abs: string): boolean {
  if (/\.(db|sqlite|sqlite3)$/.test(abs)) return true;
  return DATABASE_SIDECARS.some((suffix) => existsSync(`${abs}${suffix}`));
}

/**
 * A file named as a database as it is now, or whether it is gone or could
 * not be read. It is read through its own backup, in this process: SQLite
 * keeps its locks across its own handles, while a plain read of the
 * database file here would drop them. One SQLite says is no database, with
 * nothing of SQLite's beside it, is the plain file it is.
 */
export async function databaseContent(
  abs: string,
  stagingDir: string,
): Promise<Buffer | "gone" | "unread"> {
  const copy = join(stagingDir, "db", `${randomUUID()}`);
  try {
    if (!lstatSync(abs).isFile()) return "gone";
    mkdirSync(dirname(copy), { recursive: true, mode: 0o700 });
    const db = new Database(abs, { readonly: true, fileMustExist: true });
    try {
      await db.backup(copy);
    } finally {
      db.close();
    }
    return readFileSync(copy);
  } catch (error) {
    if (noDatabase(error) && !DATABASE_SIDECARS.some((suffix) => existsSync(`${abs}${suffix}`)))
      try {
        return await readFile(abs);
      } catch {
        // Said below.
      }
    return isGone(abs) ? "gone" : "unread";
  } finally {
    await rm(copy, { force: true });
  }
}

/** Whether SQLite says a file is no database, or one it can no longer read. */
function noDatabase(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return (
    code === "SQLITE_NOTADB" || (typeof code === "string" && code.startsWith("SQLITE_CORRUPT"))
  );
}

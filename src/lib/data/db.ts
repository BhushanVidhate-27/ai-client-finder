import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { migrate } from "@/lib/data/schema";

let db: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (db) return db;

  const dbPath =
    process.env.DATABASE_PATH ??
    path.join(process.cwd(), "data", "app.sqlite");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const opened = new DatabaseSync(dbPath);
  try {
    opened.exec("PRAGMA busy_timeout = 3000;");
    opened.exec("PRAGMA journal_mode = WAL;");
    opened.exec("PRAGMA foreign_keys = ON;");
    migrate(opened);
    db = opened;
    return opened;
  } catch (error) {
    opened.close();
    throw error;
  }
}

export function withTransaction<T>(fn: () => T): T {
  const database = getDb();
  database.exec("BEGIN");
  try {
    const result = fn();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}
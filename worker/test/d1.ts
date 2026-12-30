// D1 on Node's own SQLite, with the real migrations, so the tests run the SQL that ships.
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { Database, Statement as D1Statement } from "../src/accounts/d1";

type Value = string | number | null;

class Statement implements D1Statement {
  constructor(private readonly db: DatabaseSync, private readonly sql: string, private readonly values: Value[] = []) {}
  bind(...values: Value[]) {
    return new Statement(this.db, this.sql, values);
  }
  async first<T>(column?: string): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...this.values) as Record<string, unknown> | undefined;
    if (!row) return null;
    return (column ? row[column] : { ...row }) as T;
  }
  async all<T>() {
    return { results: this.db.prepare(this.sql).all(...this.values).map((r) => ({ ...r })) as T[] };
  }
  async run() {
    this.db.prepare(this.sql).run(...this.values);
    return { success: true };
  }
}

export function testD1(): { db: Database; sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  const dir = new URL("../migrations/", import.meta.url);
  for (const file of readdirSync(dir).sort()) sqlite.exec(readFileSync(new URL(file, dir), "utf8"));
  const db: Database = {
    prepare: (sql: string) => new Statement(sqlite, sql),
    // D1 runs a batch as one transaction.
    async batch(statements: D1Statement[]) {
      sqlite.exec("BEGIN");
      try {
        for (const s of statements) await s.run();
        sqlite.exec("COMMIT");
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
      return [];
    },
  };
  return { db, sqlite };
}

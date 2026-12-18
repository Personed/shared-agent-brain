import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyMigrations, listMigrations } from "../src/db/migrations";

function tableNames(db: Database): Set<string> {
  const rows = db
    .query("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')")
    .all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

describe("migration runner", () => {
  test("applies the initial schema exactly once", () => {
    const db = new Database(":memory:");

    try {
      const migrations = [
        "0001_initial.sql",
        "0002_search_index.sql",
        "0003_search_project_scope.sql",
      ];
      expect(listMigrations()).toEqual(migrations);
      expect(applyMigrations(db)).toEqual(migrations);
      expect(applyMigrations(db)).toEqual([]);

      const tables = tableNames(db);
      for (const table of [
        "projects",
        "decisions",
        "checkpoints",
        "locks",
        "tasks",
        "task_events",
        "sync_deliveries",
        "commits_index",
        "files",
        "symbols",
        "architecture_log",
        "audit",
        "search_fts",
        "search_fts_map",
      ]) {
        expect(tables.has(table)).toBe(true);
      }
      const searchMapColumns = db.query("PRAGMA table_info(search_fts_map)").all() as Array<{
        name: string;
      }>;
      expect(searchMapColumns.map((column) => column.name)).toContain("project_id");
    } finally {
      db.close();
    }
  });

  test("rolls back a failed migration without losing prior migrations", () => {
    const dir = mkdtempSync(join(tmpdir(), "brain-migrations-"));
    const db = new Database(":memory:");

    try {
      writeFileSync(
        join(dir, "0001_good.sql"),
        "CREATE TABLE good_migration (id INTEGER PRIMARY KEY);",
      );
      writeFileSync(
        join(dir, "0002_bad.sql"),
        "CREATE TABLE partial_migration (id INTEGER PRIMARY KEY); THIS IS INVALID SQL;",
      );

      expect(() => applyMigrations(db, dir)).toThrow("Failed to apply migration 0002_bad.sql");

      const tables = tableNames(db);
      expect(tables.has("good_migration")).toBe(true);
      expect(tables.has("partial_migration")).toBe(false);

      const versions = db
        .query("SELECT version FROM schema_version ORDER BY version")
        .all() as Array<{
        version: string;
      }>;
      expect(versions.map((row) => row.version)).toEqual(["0001_good.sql"]);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

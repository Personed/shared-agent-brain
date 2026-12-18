import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { applyMigrations } from "../src/db/migrations";

function migratedDatabase(): Database {
  const db = new Database(":memory:");
  applyMigrations(db);
  db.exec("PRAGMA foreign_keys = ON");
  return db;
}

function insertProject(db: Database): void {
  db.exec(
    "INSERT INTO projects (slug, repo_full_name) VALUES ('brain', 'Personed/shared-agent-brain')",
  );
}

describe("initial schema integrity", () => {
  test("enforces one active lock per target while allowing reuse after release", () => {
    const db = migratedDatabase();

    try {
      insertProject(db);
      db.exec(`
        INSERT INTO tasks (project_id, key, title)
        VALUES (1, 'T1', 'Storage layer');
        INSERT INTO locks (project_id, target_type, target, agent, task_id, expires_at)
        VALUES (1, 'task', 'T1', 'devin-a', 1, '2999-01-01T00:00:00Z');
      `);

      expect(() =>
        db.exec(`
          INSERT INTO locks (project_id, target_type, target, agent, task_id, expires_at)
          VALUES (1, 'task', 'T1', 'devin-b', 1, '2999-01-01T00:00:00Z')
        `),
      ).toThrow();

      db.exec("UPDATE locks SET released_at = '2999-01-01T00:00:01Z' WHERE id = 1");
      db.exec(`
        INSERT INTO locks (project_id, target_type, target, agent, task_id, expires_at)
        VALUES (1, 'task', 'T1', 'devin-b', 1, '2999-01-01T00:00:02Z')
      `);

      const count = db.query("SELECT COUNT(*) AS count FROM locks").get() as { count: number };
      expect(count.count).toBe(2);
    } finally {
      db.close();
    }
  });

  test("keeps decisions append-only", () => {
    const db = migratedDatabase();

    try {
      insertProject(db);
      db.exec(`
        INSERT INTO decisions (project_id, title, decision, rationale, author_agent)
        VALUES (1, 'Storage', 'Use SQLite WAL', 'Low memory footprint', 'devin-a')
      `);

      expect(() => db.exec("UPDATE decisions SET title = 'Changed' WHERE id = 1")).toThrow(
        "decisions are append-only",
      );
      expect(() => db.exec("DELETE FROM decisions WHERE id = 1")).toThrow(
        "decisions are append-only",
      );
    } finally {
      db.close();
    }
  });

  test("supports contentless FTS rowid lookup and delete commands", () => {
    const db = migratedDatabase();

    try {
      db.exec(`
        INSERT INTO search_fts (rowid, kind, ref_id, title, body)
        VALUES (7, 'decision', 1, 'SQLite WAL', 'Use sqlite wal for low memory')
      `);

      const found = db
        .query("SELECT rowid FROM search_fts WHERE search_fts MATCH 'sqlite'")
        .all() as Array<{
        rowid: number;
      }>;
      expect(found.map((row) => row.rowid)).toEqual([7]);

      db.exec(`
        INSERT INTO search_fts (search_fts, rowid, kind, ref_id, title, body)
        VALUES ('delete', 7, 'decision', 1, 'SQLite WAL', 'Use sqlite wal for low memory')
      `);
      expect(
        db.query("SELECT rowid FROM search_fts WHERE search_fts MATCH 'sqlite'").all(),
      ).toEqual([]);
    } finally {
      db.close();
    }
  });
});

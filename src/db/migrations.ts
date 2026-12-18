import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export type MigrationExecutor = {
  exec(sql: string): unknown;
  query(sql: string): { all(): unknown[] };
};

const defaultMigrationsDir = fileURLToPath(new URL("./migrations", import.meta.url));
const migrationFilePattern = /^\d+_[a-z0-9_]+\.sql$/i;

function quoteSqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function ensureSchemaVersionTable(db: MigrationExecutor): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_version (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    )
  `);
}

function appliedVersions(db: MigrationExecutor): Set<string> {
  const rows = db.query("SELECT version FROM schema_version").all();
  return new Set(
    rows
      .map((row) =>
        typeof row === "object" && row !== null
          ? (row as { version?: unknown }).version
          : undefined,
      )
      .filter((version): version is string => typeof version === "string"),
  );
}

export function listMigrations(migrationsDir = defaultMigrationsDir): string[] {
  return readdirSync(migrationsDir)
    .filter((file) => migrationFilePattern.test(file))
    .sort();
}

export function applyMigrations(
  db: MigrationExecutor,
  migrationsDir = defaultMigrationsDir,
): string[] {
  ensureSchemaVersionTable(db);
  const applied = appliedVersions(db);
  const newlyApplied: string[] = [];

  for (const file of listMigrations(migrationsDir)) {
    if (applied.has(file)) {
      continue;
    }

    const sql = readFileSync(join(migrationsDir, file), "utf8");
    let transactionOpen = false;

    try {
      db.exec("BEGIN IMMEDIATE");
      transactionOpen = true;
      db.exec(sql);
      db.exec(`INSERT INTO schema_version (version) VALUES (${quoteSqlString(file)})`);
      db.exec("COMMIT");
      transactionOpen = false;
      newlyApplied.push(file);
    } catch (error) {
      if (transactionOpen) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // Preserve the migration failure as the primary error.
        }
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to apply migration ${file}: ${message}`);
    }
  }

  return newlyApplied;
}

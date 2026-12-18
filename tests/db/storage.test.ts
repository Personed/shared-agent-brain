import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { createBackup, verifyBackup } from "../../src/db/backup";
import { all, BrainDatabase, get, run } from "../../src/db/client";
import { BrainRepository } from "../../src/db/repository";
import { deleteSearchEntry, searchIndex, upsertSearchEntry } from "../../src/db/search";

const SCHEMA = `
CREATE TABLE projects(id INTEGER PRIMARY KEY, slug TEXT UNIQUE, repo_full_name TEXT, created_at TEXT);
CREATE TABLE decisions(id INTEGER PRIMARY KEY, project_id INTEGER, title TEXT, decision TEXT, rationale TEXT,
  alternatives TEXT, tags TEXT, refs TEXT, supersedes_id INTEGER NULL, author_agent TEXT, created_at TEXT);
CREATE TABLE checkpoints(id INTEGER PRIMARY KEY, project_id INTEGER, agent TEXT, summary TEXT, files_touched TEXT,
  next_steps TEXT, branch TEXT, commit_sha TEXT, created_at TEXT);
CREATE TABLE locks(id INTEGER PRIMARY KEY, project_id INTEGER, target_type TEXT, target TEXT,
  agent TEXT, task_id INTEGER NULL, acquired_at TEXT, expires_at TEXT, released_at TEXT NULL);
CREATE UNIQUE INDEX locks_active_unique ON locks(project_id, target_type, target) WHERE released_at IS NULL;
CREATE TABLE tasks(id INTEGER PRIMARY KEY, project_id INTEGER, key TEXT, title TEXT, status TEXT,
  assignee TEXT, updated_at TEXT);
CREATE TABLE task_events(id INTEGER PRIMARY KEY, task_id INTEGER, from_status TEXT, to_status TEXT, agent TEXT, note TEXT, created_at TEXT);
CREATE TABLE sync_deliveries(delivery_id TEXT PRIMARY KEY, received_at TEXT, status TEXT);
CREATE TABLE commits_index(project_id INTEGER, sha TEXT, indexed_at TEXT, PRIMARY KEY(project_id, sha));
CREATE TABLE files(id INTEGER PRIMARY KEY, project_id INTEGER, path TEXT, last_sha TEXT, language TEXT,
  removed INTEGER DEFAULT 0, UNIQUE(project_id, path));
CREATE TABLE symbols(id INTEGER PRIMARY KEY, file_id INTEGER, name TEXT, kind TEXT, line_start INTEGER, line_end INTEGER, last_sha TEXT);
CREATE TABLE architecture_log(id INTEGER PRIMARY KEY, project_id INTEGER, sha TEXT, path TEXT, change TEXT,
  summary TEXT, created_at TEXT);
CREATE TABLE audit(id INTEGER PRIMARY KEY, agent TEXT, action TEXT, target TEXT, created_at TEXT);
CREATE VIRTUAL TABLE search_fts USING fts5(kind, ref_id, title, body, content='');
`;

let dir: string;
let dbPath: string;
let brain: BrainDatabase;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "brain-db-test-"));
  dbPath = join(dir, "brain.db");
  brain = new BrainDatabase({ path: dbPath, readConnections: 2 });
  await brain.write((db) => db.exec(SCHEMA));
});

afterEach(async () => {
  await brain.close();
  await rm(dir, { recursive: true, force: true });
});

describe("BrainDatabase", () => {
  test("opens SQLite with required durability pragmas", () => {
    const pragmas = brain.read((db) => ({
      journalMode: get<{ journal_mode: string }>(db, "PRAGMA journal_mode")?.journal_mode,
      synchronous: get<{ synchronous: number }>(db, "PRAGMA synchronous")?.synchronous,
      foreignKeys: get<{ foreign_keys: number }>(db, "PRAGMA foreign_keys")?.foreign_keys,
      busyTimeout: get<{ timeout: number }>(db, "PRAGMA busy_timeout")?.timeout,
    }));

    expect(pragmas).toEqual({
      journalMode: "wal",
      synchronous: 1,
      foreignKeys: 1,
      busyTimeout: 5000,
    });
  });

  test("serializes async writes through the single-writer queue", async () => {
    const events: string[] = [];
    const write = (name: string, delay: number) => brain.write(async () => {
      events.push(`${name}:start`);
      await new Promise((resolve) => setTimeout(resolve, delay));
      run(brain.writer, "INSERT INTO projects(slug, created_at) VALUES (?, ?)", [name, new Date().toISOString()]);
      events.push(`${name}:end`);
    });

    await Promise.all([write("a", 10), write("b", 1), write("c", 1)]);
    expect(events).toEqual(["a:start", "a:end", "b:start", "b:end", "c:start", "c:end"]);
    expect(brain.read((db) => all(db, "SELECT slug FROM projects ORDER BY slug")).map((row) => row.slug)).toEqual(["a", "b", "c"]);
  });

  test("writeTransaction uses immediate transactions and rolls back on error", async () => {
    let observedError = false;
    try {
      await brain.writeTransaction((db) => {
        run(db, "INSERT INTO projects(slug, created_at) VALUES ('rollback-me', 'now')");
        throw new Error("boom");
      });
    } catch {
      observedError = true;
    }

    expect(observedError).toBe(true);
    expect(brain.read((db) => get(db, "SELECT slug FROM projects WHERE slug = 'rollback-me'"))).toBeNull();
  });

  test("supports multiple concurrent readers", async () => {
    await brain.write((db) => run(db, "INSERT INTO projects(slug, created_at) VALUES ('readable', 'now')"));
    const readers = Array.from({ length: 4 }, () => new Database(dbPath, { readonly: true, create: false }));
    try {
      const results = readers.map((reader) => reader.query("SELECT count(*) AS count FROM projects").get() as { count: number });
      expect(results.every((row) => row.count === 1)).toBe(true);
    } finally {
      readers.forEach((reader) => reader.close());
    }
  });
});

describe("search index", () => {
  test("upserts, updates, searches, and deletes contentless FTS entries", async () => {
    await brain.writeTransaction((db) => {
      upsertSearchEntry(db, { kind: "decision", refId: "1", title: "Use SQLite", body: "WAL storage decision" });
      upsertSearchEntry(db, { kind: "decision", refId: "1", title: "Use SQLite", body: "updated storage rationale" });
      upsertSearchEntry(db, { kind: "checkpoint", refId: "2", title: "Checkpoint", body: "implemented symbols" });
    });

    let hits = brain.read((db) => searchIndex(db, "storage"));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ kind: "decision", refId: "1", body: "updated storage rationale" });

    await brain.writeTransaction((db) => {
      expect(deleteSearchEntry(db, "decision", "1")).toBe(true);
    });
    hits = brain.read((db) => searchIndex(db, "storage"));
    expect(hits).toHaveLength(0);
  });
});

describe("BrainRepository", () => {
  test("stores decisions/checkpoints in SQLite and FTS", async () => {
    const repository = new BrainRepository(brain);
    const project = await repository.ensureProject("brain", "Personed/shared-agent-brain");
    const decisionId = await repository.addDecision({
      projectId: project.id,
      title: "Storage layout",
      decision: "Use SQLite WAL",
      rationale: "low memory and simple operations",
      authorAgent: "devin",
    });
    await repository.addCheckpoint({
      projectId: project.id,
      agent: "devin",
      summary: "Implemented storage layer",
      nextSteps: "wire MCP tools",
    });

    expect(decisionId).toBeGreaterThan(0);
    expect(brain.read((db) => searchIndex(db, "SQLite", { kind: "decision" }))).toHaveLength(1);
    expect(brain.read((db) => searchIndex(db, "storage", { kind: "checkpoint" }))).toHaveLength(1);
    expect(brain.read((db) => all(db, "SELECT action FROM audit ORDER BY id")).length).toBeGreaterThanOrEqual(3);
  });

  test("replaces file symbols and removes stale symbol index entries", async () => {
    const repository = new BrainRepository(brain);
    const project = await repository.ensureProject("brain");
    const first = await repository.replaceFileSymbols(project.id, "src/index.ts", "sha1", "typescript", [
      { name: "oldSymbol", kind: "function", lineStart: 1, lineEnd: 3 },
    ]);
    expect(first.symbolIds).toHaveLength(1);
    expect(brain.read((db) => searchIndex(db, "oldSymbol", { kind: "symbol" }))).toHaveLength(1);

    await repository.replaceFileSymbols(project.id, "src/index.ts", "sha2", "typescript", [
      { name: "newSymbol", kind: "function", lineStart: 1, lineEnd: 5 },
    ]);
    expect(brain.read((db) => searchIndex(db, "oldSymbol", { kind: "symbol" }))).toHaveLength(0);
    expect(brain.read((db) => searchIndex(db, "newSymbol", { kind: "symbol" }))).toHaveLength(1);
    expect(brain.read((db) => all(db, "SELECT * FROM symbols"))).toHaveLength(1);
  });

  test("enforces task state machine transitions", async () => {
    const repository = new BrainRepository(brain);
    const project = await repository.ensureProject("brain");
    await brain.write((db) => run(
      db,
      "INSERT INTO tasks(project_id, key, title, status, assignee, updated_at) VALUES (?, ?, ?, 'todo', ?, ?)",
      [project.id, "T1", "storage", "devin", new Date().toISOString()],
    ));

    let invalid = false;
    try {
      await repository.transitionTask(1, "done", "devin");
    } catch {
      invalid = true;
    }
    expect(invalid).toBe(true);

    await repository.transitionTask(1, "in_progress", "devin");
    await repository.transitionTask(1, "review", "devin");
    await repository.transitionTask(1, "done", "devin");
    expect(brain.read((db) => all(db, "SELECT from_status, to_status FROM task_events ORDER BY id"))).toEqual([
      { from_status: "todo", to_status: "in_progress" },
      { from_status: "in_progress", to_status: "review" },
      { from_status: "review", to_status: "done" },
    ]);
  });

  test("acquires, renews, blocks conflicting agents, and releases locks", async () => {
    const repository = new BrainRepository(brain);
    const project = await repository.ensureProject("brain");
    const first = await repository.acquireLock(project.id, "file", "src/index.ts", "devin-a");
    expect(first.acquired).toBe(true);

    const conflict = await repository.acquireLock(project.id, "file", "src/index.ts", "devin-b");
    expect(conflict).toMatchObject({ acquired: false, heldBy: "devin-a" });

    const renewed = await repository.acquireLock(project.id, "file", "src/index.ts", "devin-a");
    expect(renewed.acquired).toBe(true);
    expect(await repository.releaseLock(Number(first.lockId), "devin-a")).toBe(true);
    expect(await repository.listActiveLocks(project.id)).toHaveLength(0);
  });
});

describe("backup", () => {
  test("creates a restorable backup and prunes to retention", async () => {
    await brain.write((db) => run(db, "INSERT INTO projects(slug, created_at) VALUES ('backup-me', 'now')"));
    const backupDir = join(dir, "backups");
    const backupPaths = [];
    for (let index = 0; index < 9; index += 1) {
      backupPaths.push(await createBackup(brain, { backupDir, retain: 7 }));
    }

    expect(backupPaths.every((path) => path.length > 0)).toBe(true);
    expect((await readdir(backupDir)).filter((name) => name.endsWith(".db"))).toHaveLength(7);
    expect(await verifyBackup(backupPaths[backupPaths.length - 1])).toBe(true);

    const restored = new Database(backupPaths[backupPaths.length - 1], { readonly: true, create: false });
    try {
      expect(restored.query("SELECT slug FROM projects WHERE slug = 'backup-me'").get()).toEqual({ slug: "backup-me" });
    } finally {
      restored.close();
    }
  });
});

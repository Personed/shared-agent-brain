import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBackup, startBackupJob, verifyBackup } from "../../src/db/backup";
import { BrainDatabase, all, get, run } from "../../src/db/client";
import { applyMigrations } from "../../src/db/migrations";
import { BrainRepository } from "../../src/db/repository";
import { deleteSearchEntry, searchIndex, upsertSearchEntry } from "../../src/db/search";

let dir: string;
let dbPath: string;
let brain: BrainDatabase;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "brain-db-test-"));
  dbPath = join(dir, "brain.db");
  brain = new BrainDatabase({ path: dbPath, readConnections: 2 });
  await brain.migrate(applyMigrations);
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
    const write = (name: string, delay: number) =>
      brain.write(async (db) => {
        events.push(`${name}:start`);
        await new Promise((resolve) => setTimeout(resolve, delay));
        run(db, "INSERT INTO projects(slug, created_at) VALUES (?, ?)", [
          name,
          new Date().toISOString(),
        ]);
        events.push(`${name}:end`);
      });

    await Promise.all([write("a", 10), write("b", 1), write("c", 1)]);
    expect(events).toEqual(["a:start", "a:end", "b:start", "b:end", "c:start", "c:end"]);
    expect(
      brain.read((db) => all(db, "SELECT slug FROM projects ORDER BY slug")).map((row) => row.slug),
    ).toEqual(["a", "b", "c"]);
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
    expect(
      brain.read((db) => get(db, "SELECT slug FROM projects WHERE slug = 'rollback-me'")),
    ).toBeNull();
  });

  test("supports multiple concurrent readers", async () => {
    await brain.write((db) =>
      run(db, "INSERT INTO projects(slug, created_at) VALUES ('readable', 'now')"),
    );
    const readers = Array.from(
      { length: 4 },
      () => new Database(dbPath, { readonly: true, create: false }),
    );
    try {
      const results = readers.map(
        (reader) =>
          reader.query("SELECT count(*) AS count FROM projects").get() as { count: number },
      );
      expect(results.every((row) => row.count === 1)).toBe(true);
    } finally {
      for (const reader of readers) {
        reader.close();
      }
    }
  });
});

describe("search index", () => {
  test("upserts, updates, searches, and deletes contentless FTS entries", async () => {
    await brain.writeTransaction((db) => {
      upsertSearchEntry(db, {
        kind: "decision",
        refId: "1",
        projectId: 1,
        title: "Use SQLite",
        body: "WAL storage decision",
      });
      upsertSearchEntry(db, {
        kind: "decision",
        refId: "1",
        projectId: 1,
        title: "Use SQLite",
        body: "updated storage rationale",
      });
      upsertSearchEntry(db, {
        kind: "checkpoint",
        refId: "2",
        projectId: 1,
        title: "Checkpoint",
        body: "implemented symbols",
      });
    });

    let hits = brain.read((db) => searchIndex(db, "storage"));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      kind: "decision",
      refId: "1",
      body: "updated storage rationale",
    });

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
    expect(
      brain.read((db) => all(db, "SELECT action FROM audit ORDER BY id")).length,
    ).toBeGreaterThanOrEqual(3);
  });

  test("scopes FTS hits by project", async () => {
    const repository = new BrainRepository(brain);
    const firstProject = await repository.ensureProject("first-project");
    const secondProject = await repository.ensureProject("second-project");
    const firstDecision = await repository.addDecision({
      projectId: firstProject.id,
      title: "Shared search term",
      decision: "first project uses isolated search",
      rationale: "project scoped",
    });
    await repository.addDecision({
      projectId: secondProject.id,
      title: "Shared search term",
      decision: "second project uses isolated search",
      rationale: "project scoped",
    });

    const hits = brain.read((db) =>
      searchIndex(db, "isolated", { projectId: firstProject.id, kind: "decision" }),
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]?.refId).toBe(String(firstDecision));
  });

  test("ranks recent project-scoped FTS hits above older equivalent hits", async () => {
    const repository = new BrainRepository(brain);
    const targetProject = await repository.ensureProject("ranked-project");
    const otherProject = await repository.ensureProject("other-ranked-project");
    const checkpoint = {
      agent: "rank-agent",
      summary: "recency ranking probe",
      nextSteps: "same ranking body",
    };
    const oldId = await repository.addCheckpoint({ projectId: targetProject.id, ...checkpoint });
    const newId = await repository.addCheckpoint({ projectId: targetProject.id, ...checkpoint });
    await repository.addCheckpoint({ projectId: otherProject.id, ...checkpoint });

    const oldDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const newDate = new Date().toISOString();
    await brain.write((db) => {
      run(db, "UPDATE checkpoints SET created_at = ? WHERE id = ?", [oldDate, oldId]);
      run(db, "UPDATE checkpoints SET created_at = ? WHERE id = ?", [newDate, newId]);
    });

    const hits = brain.read((db) =>
      searchIndex(db, "recency", {
        projectId: targetProject.id,
        kind: "checkpoint",
        limit: 10,
      }),
    );

    expect(hits.map((hit) => hit.refId)).toEqual([String(newId), String(oldId)]);
    expect(hits.every((hit) => hit.projectId === targetProject.id)).toBe(true);
    expect(hits[0]?.recencyScore).toBeGreaterThan(hits[1]?.recencyScore ?? 0);
  });

  test("replaces file symbols and removes stale symbol index entries", async () => {
    const repository = new BrainRepository(brain);
    const project = await repository.ensureProject("brain");
    const first = await repository.replaceFileSymbols(
      project.id,
      "src/index.ts",
      "sha1",
      "typescript",
      [{ name: "oldSymbol", kind: "function", lineStart: 1, lineEnd: 3 }],
    );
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
    await brain.write((db) =>
      run(
        db,
        "INSERT INTO tasks(project_id, key, title, status, assignee, updated_at) VALUES (?, ?, ?, 'todo', ?, ?)",
        [project.id, "T1", "storage", "devin", new Date().toISOString()],
      ),
    );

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
    expect(
      brain.read((db) => all(db, "SELECT from_status, to_status FROM task_events ORDER BY id")),
    ).toEqual([
      { from_status: "todo", to_status: "in_progress" },
      { from_status: "in_progress", to_status: "review" },
      { from_status: "review", to_status: "done" },
    ]);
  });

  test("rolls back task transition when another agent holds the task lock", async () => {
    const repository = new BrainRepository(brain);
    const project = await repository.ensureProject("brain");
    await brain.write((db) =>
      run(
        db,
        "INSERT INTO tasks(project_id, key, title, status, assignee, updated_at) VALUES (?, ?, ?, 'todo', ?, ?)",
        [project.id, "T1", "storage", "devin", new Date().toISOString()],
      ),
    );
    await repository.acquireLock(project.id, "task", "1", "other-agent", { taskId: 1 });

    await expect(
      repository.transitionTaskWithLock({
        projectId: project.id,
        taskId: 1,
        toStatus: "in_progress",
        agent: "devin",
        acquireLock: true,
      }),
    ).rejects.toThrow("task lock held by other-agent");

    expect(
      brain.read(
        (db) => get<{ status: string }>(db, "SELECT status FROM tasks WHERE id = 1")?.status,
      ),
    ).toBe("todo");
    expect(brain.read((db) => all(db, "SELECT * FROM task_events WHERE task_id = 1"))).toHaveLength(
      0,
    );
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
    await brain.write((db) =>
      run(db, "INSERT INTO projects(slug, created_at) VALUES ('backup-me', 'now')"),
    );
    const backupDir = join(dir, "backups");
    const backupPaths: string[] = [];
    for (let index = 0; index < 9; index += 1) {
      backupPaths.push(await createBackup(brain, { backupDir, retain: 7 }));
    }

    expect(backupPaths.every((path) => path.length > 0)).toBe(true);
    expect((await readdir(backupDir)).filter((name) => name.endsWith(".db"))).toHaveLength(7);
    const latestBackup = backupPaths[backupPaths.length - 1];
    expect(latestBackup).toBeDefined();
    if (!latestBackup) {
      throw new Error("backup was not created");
    }
    expect(await verifyBackup(latestBackup)).toBe(true);

    const restored = new Database(latestBackup, { readonly: true, create: false });
    try {
      expect(restored.query("SELECT slug FROM projects WHERE slug = 'backup-me'").get()).toEqual({
        slug: "backup-me",
      });
    } finally {
      restored.close();
    }
  });

  test("runs the backup job immediately and reports no errors", async () => {
    await brain.write((db) =>
      run(db, "INSERT INTO projects(slug, created_at) VALUES ('job-backup', 'now')"),
    );
    const backupDir = join(dir, "job-backups");
    let errorCount = 0;
    const stop = startBackupJob(brain, {
      backupDir,
      retain: 7,
      runImmediately: true,
      onError: () => {
        errorCount += 1;
      },
    });

    try {
      const deadline = Date.now() + 1_000;
      let backups: string[] = [];
      while (Date.now() < deadline) {
        backups = await readdir(backupDir).catch(() => [] as string[]);
        if (backups.some((name) => name.endsWith(".db"))) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(backups.some((name) => name.endsWith(".db"))).toBe(true);
      expect(errorCount).toBe(0);
    } finally {
      stop();
    }
  });
});

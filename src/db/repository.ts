import type { Database, SQLQueryBindings } from "bun:sqlite";
import { type EmbeddingRuntime, embedTextsSafely, vectorOptions } from "../domain/embeddings";
import { type BrainDatabase, all, get, run } from "./client";
import { deleteSearchEntry, upsertSearchEntry } from "./search";
import { deleteVectorEntry, upsertVectorEntry } from "./vec";

export interface ProjectRow {
  id: number;
  slug: string;
  repo_full_name: string | null;
  created_at: string;
}

export interface DecisionInput {
  projectId: number;
  title: string;
  decision: string;
  rationale: string;
  alternatives?: string | null;
  tags?: string | null;
  refs?: string | null;
  supersedesId?: number | null;
  authorAgent?: string | null;
}

export interface CheckpointInput {
  projectId: number;
  agent: string;
  summary: string;
  filesTouched?: string | null;
  nextSteps?: string | null;
  branch?: string | null;
  commitSha?: string | null;
}

export interface SymbolInput {
  name: string;
  kind: string;
  lineStart: number;
  lineEnd: number;
}

export interface ArchitectureLogInput {
  projectId: number;
  sha: string;
  path: string;
  change: string;
  summary: string;
}

type TaskStatus = "todo" | "in_progress" | "blocked" | "review" | "done";

const MAX_EMBEDDED_ITEMS_PER_WRITE = 256;

const VALID_TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  todo: ["in_progress"],
  in_progress: ["review", "blocked", "todo"],
  blocked: ["in_progress", "todo"],
  review: ["done", "todo"],
  done: [],
};

function now() {
  return new Date().toISOString();
}

function nullable(value: string | number | null | undefined): SQLQueryBindings {
  return value ?? null;
}

export class BrainRepository {
  constructor(
    private readonly brain: BrainDatabase,
    private readonly embedding?: EmbeddingRuntime,
  ) {}

  ensureProject(slug: string, repoFullName?: string | null) {
    return this.brain.writeTransaction((db) => {
      run(
        db,
        `INSERT INTO projects(slug, repo_full_name, created_at) VALUES (?, ?, ?)
         ON CONFLICT(slug) DO UPDATE SET repo_full_name = COALESCE(excluded.repo_full_name, projects.repo_full_name)`,
        [slug, nullable(repoFullName), now()],
      );
      const project = get<ProjectRow>(db, "SELECT * FROM projects WHERE slug = ?", [slug]);
      if (!project) {
        throw new Error(`project not found after upsert: ${slug}`);
      }
      insertAudit(db, "repository", "project.upsert", slug);
      return project;
    });
  }

  async addDecision(input: DecisionInput) {
    const body = [input.decision, input.rationale, input.alternatives, input.tags, input.refs]
      .filter(Boolean)
      .join("\n");
    const [embedding] = await embedTextsSafely(this.embedding, [`${input.title}\n${body}`]);
    return this.brain.writeTransaction((db) => {
      const createdAt = now();
      const result = run(
        db,
        `INSERT INTO decisions(project_id, title, decision, rationale, alternatives, tags, refs, supersedes_id, author_agent, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          input.projectId,
          input.title,
          input.decision,
          input.rationale,
          nullable(input.alternatives),
          nullable(input.tags),
          nullable(input.refs),
          nullable(input.supersedesId),
          nullable(input.authorAgent),
          createdAt,
        ],
      );
      const id = Number(result.lastInsertRowid);
      const searchRowid = upsertSearchEntry(db, {
        kind: "decision",
        refId: String(id),
        projectId: input.projectId,
        title: input.title,
        body,
      });
      if (embedding && this.embedding) {
        upsertVectorEntry(
          db,
          {
            rowid: searchRowid,
            kind: "decision",
            refId: String(id),
            projectId: input.projectId,
            embedding,
          },
          vectorOptions(this.embedding),
        );
      }
      insertAudit(db, input.authorAgent ?? "unknown", "decision.create", `decision:${id}`);
      return id;
    });
  }

  async addCheckpoint(input: CheckpointInput) {
    const body = [input.summary, input.filesTouched, input.nextSteps, input.branch, input.commitSha]
      .filter(Boolean)
      .join("\n");
    const [embedding] = await embedTextsSafely(this.embedding, [
      `Checkpoint by ${input.agent}\n${body}`,
    ]);
    return this.brain.writeTransaction((db) => {
      const result = run(
        db,
        `INSERT INTO checkpoints(project_id, agent, summary, files_touched, next_steps, branch, commit_sha, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          input.projectId,
          input.agent,
          input.summary,
          nullable(input.filesTouched),
          nullable(input.nextSteps),
          nullable(input.branch),
          nullable(input.commitSha),
          now(),
        ],
      );
      const id = Number(result.lastInsertRowid);
      const searchRowid = upsertSearchEntry(db, {
        kind: "checkpoint",
        refId: String(id),
        projectId: input.projectId,
        title: `Checkpoint by ${input.agent}`,
        body,
      });
      if (embedding && this.embedding) {
        upsertVectorEntry(
          db,
          {
            rowid: searchRowid,
            kind: "checkpoint",
            refId: String(id),
            projectId: input.projectId,
            embedding,
          },
          vectorOptions(this.embedding),
        );
      }
      insertAudit(db, input.agent, "checkpoint.create", `checkpoint:${id}`);
      return id;
    });
  }

  async addArchitectureLog(input: ArchitectureLogInput) {
    const [id] = await this.addArchitectureLogs([input]);
    if (id === undefined) {
      throw new Error("architecture log insert did not return an id");
    }
    return id;
  }

  async addArchitectureLogs(inputs: ArchitectureLogInput[]) {
    const bodies = inputs.map((input) => [input.summary, input.sha, input.path].join("\n"));
    const embeddings = await embedTextsSafely(
      this.embedding,
      inputs
        .slice(0, MAX_EMBEDDED_ITEMS_PER_WRITE)
        .map((input, index) => `${input.change}: ${input.path}\n${bodies[index] ?? ""}`),
    );
    return this.brain.writeTransaction((db) => {
      const ids: number[] = [];
      for (const [index, input] of inputs.entries()) {
        const result = run(
          db,
          `INSERT INTO architecture_log(project_id, sha, path, change, summary, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [input.projectId, input.sha, input.path, input.change, input.summary, now()],
        );
        const id = Number(result.lastInsertRowid);
        ids.push(id);
        const searchRowid = upsertSearchEntry(db, {
          kind: "architecture",
          refId: String(id),
          projectId: input.projectId,
          title: `${input.change}: ${input.path}`,
          body: bodies[index] ?? "",
        });
        const embedding = embeddings[index];
        if (embedding && this.embedding) {
          upsertVectorEntry(
            db,
            {
              rowid: searchRowid,
              kind: "architecture",
              refId: String(id),
              projectId: input.projectId,
              embedding,
            },
            vectorOptions(this.embedding),
          );
        }
        insertAudit(db, "sync", "architecture_log.create", `architecture_log:${id}`);
      }
      return ids;
    });
  }

  async replaceFileSymbols(
    projectId: number,
    path: string,
    sha: string,
    language: string,
    symbols: SymbolInput[],
    removed = false,
  ) {
    const bodies = symbols.map((symbol) => `${path}\n${symbol.name}\n${symbol.kind}`);
    const embeddings = await embedTextsSafely(
      this.embedding,
      bodies.slice(0, MAX_EMBEDDED_ITEMS_PER_WRITE),
    );
    return this.brain.writeTransaction((db) => {
      run(
        db,
        `INSERT INTO files(project_id, path, last_sha, language, removed) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(project_id, path) DO UPDATE SET last_sha = excluded.last_sha, language = excluded.language, removed = excluded.removed`,
        [projectId, path, sha, language, removed ? 1 : 0],
      );
      const file = get<{ id: number }>(
        db,
        "SELECT id FROM files WHERE project_id = ? AND path = ?",
        [projectId, path],
      );
      if (!file) {
        throw new Error(`file not found after upsert: ${path}`);
      }
      const oldSymbols = all<{ id: number }>(db, "SELECT id FROM symbols WHERE file_id = ?", [
        file.id,
      ]);
      for (const symbol of oldSymbols) {
        deleteSearchEntry(db, "symbol", String(symbol.id));
        if (this.embedding) {
          deleteVectorEntry(
            db,
            "symbol",
            String(symbol.id),
            projectId,
            vectorOptions(this.embedding),
          );
        }
      }
      run(db, "DELETE FROM symbols WHERE file_id = ?", [file.id]);

      const ids: number[] = [];
      for (const [index, symbol] of symbols.entries()) {
        const result = run(
          db,
          "INSERT INTO symbols(file_id, name, kind, line_start, line_end, last_sha) VALUES (?, ?, ?, ?, ?, ?)",
          [file.id, symbol.name, symbol.kind, symbol.lineStart, symbol.lineEnd, sha],
        );
        const id = Number(result.lastInsertRowid);
        ids.push(id);
        const searchRowid = upsertSearchEntry(db, {
          kind: "symbol",
          refId: String(id),
          projectId,
          title: `${symbol.kind} ${symbol.name}`,
          body: bodies[index] ?? "",
        });
        const embedding = index < MAX_EMBEDDED_ITEMS_PER_WRITE ? embeddings[index] : null;
        if (embedding && this.embedding) {
          upsertVectorEntry(
            db,
            {
              rowid: searchRowid,
              kind: "symbol",
              refId: String(id),
              projectId,
              embedding,
            },
            vectorOptions(this.embedding),
          );
        }
      }
      insertAudit(db, "sync", "file.symbols.replace", path);
      return { fileId: file.id, symbolIds: ids };
    });
  }

  transitionTask(
    taskId: number,
    toStatus: TaskStatus,
    agent = "unknown",
    note: string | null = null,
  ) {
    return this.brain.writeTransaction((db) =>
      transitionTaskInDb(db, taskId, toStatus, agent, note),
    );
  }

  transitionTaskWithLock(input: {
    projectId: number;
    taskId: number;
    toStatus: TaskStatus;
    agent: string;
    note?: string | null;
    acquireLock?: boolean;
    releaseLock?: boolean;
  }) {
    return this.brain.writeTransaction((db) => {
      const transition = transitionTaskInDb(
        db,
        input.taskId,
        input.toStatus,
        input.agent,
        input.note ?? null,
      );
      let lock: unknown = null;
      if (input.acquireLock) {
        const acquisition = acquireLockInDb(
          db,
          input.projectId,
          "task",
          String(input.taskId),
          input.agent,
          { taskId: input.taskId },
        );
        if (!acquisition.acquired) {
          throw new Error(`task lock held by ${acquisition.heldBy} until ${acquisition.expiresAt}`);
        }
        lock = acquisition;
      }
      if (input.releaseLock) {
        releaseTaskLockInDb(db, input.projectId, input.taskId, input.agent);
      }
      return { ...transition, lock };
    });
  }

  listActiveLocks(projectId: number, target?: string) {
    return this.brain.read((db) => {
      const filter = target ? "AND target = ?" : "";
      const params: SQLQueryBindings[] = target ? [projectId, now(), target] : [projectId, now()];
      return all(
        db,
        `SELECT * FROM locks
         WHERE project_id = ? AND released_at IS NULL AND expires_at > ? ${filter}
         ORDER BY expires_at`,
        params,
      );
    });
  }

  acquireLock(
    projectId: number,
    targetType: string,
    target: string,
    agent: string,
    options: { taskId?: number | null; ttlMs?: number } = {},
  ) {
    return this.brain.writeTransaction((db) =>
      acquireLockInDb(db, projectId, targetType, target, agent, options),
    );
  }

  releaseLock(lockId: number, agent: string) {
    return this.brain.writeTransaction((db) => {
      const releasedAt = now();
      const result = run(
        db,
        "UPDATE locks SET released_at = ? WHERE id = ? AND agent = ? AND released_at IS NULL",
        [releasedAt, lockId, agent],
      );
      if (result.changes > 0) {
        insertAudit(db, agent, "lock.release", `lock:${lockId}`);
      }
      return result.changes > 0;
    });
  }
}

function transitionTaskInDb(
  db: Database,
  taskId: number,
  toStatus: TaskStatus,
  agent: string,
  note: string | null,
) {
  const task = get<{ id: number; status: TaskStatus }>(
    db,
    "SELECT id, status FROM tasks WHERE id = ?",
    [taskId],
  );
  if (!task) {
    throw new Error(`task not found: ${taskId}`);
  }
  if (!VALID_TRANSITIONS[task.status].includes(toStatus)) {
    throw new Error(`invalid task transition: ${task.status} -> ${toStatus}`);
  }
  const changedAt = now();
  run(db, "UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?", [
    toStatus,
    changedAt,
    taskId,
  ]);
  run(
    db,
    "INSERT INTO task_events(task_id, from_status, to_status, agent, note, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    [taskId, task.status, toStatus, agent, note, changedAt],
  );
  insertAudit(db, agent, "task.transition", `task:${taskId}`);
  return { from: task.status, to: toStatus };
}

function acquireLockInDb(
  db: Database,
  projectId: number,
  targetType: string,
  target: string,
  agent: string,
  options: { taskId?: number | null; ttlMs?: number } = {},
) {
  expireLocks(db, projectId);
  const acquiredAt = now();
  const expiresAt = new Date(Date.now() + (options.ttlMs ?? 30 * 60_000)).toISOString();
  const existing = get<{ id: number; agent: string; expires_at: string }>(
    db,
    `SELECT id, agent, expires_at FROM locks
     WHERE project_id = ? AND target_type = ? AND target = ? AND released_at IS NULL AND expires_at > ?`,
    [projectId, targetType, target, acquiredAt],
  );
  if (existing && existing.agent !== agent) {
    return { acquired: false, heldBy: existing.agent, expiresAt: existing.expires_at };
  }
  if (existing) {
    run(db, "UPDATE locks SET expires_at = ? WHERE id = ?", [expiresAt, existing.id]);
    insertAudit(db, agent, "lock.renew", `${targetType}:${target}`);
    return { acquired: true, lockId: existing.id, expiresAt };
  }
  const result = run(
    db,
    `INSERT INTO locks(project_id, target_type, target, agent, task_id, acquired_at, expires_at, released_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
    [projectId, targetType, target, agent, nullable(options.taskId), acquiredAt, expiresAt],
  );
  insertAudit(db, agent, "lock.acquire", `${targetType}:${target}`);
  return { acquired: true, lockId: Number(result.lastInsertRowid), expiresAt };
}

function releaseTaskLockInDb(db: Database, projectId: number, taskId: number, agent: string) {
  const lock = get<{ id: number }>(
    db,
    `SELECT id FROM locks
     WHERE project_id = ? AND target_type = 'task' AND target = ? AND agent = ?
       AND released_at IS NULL AND expires_at > ?
     ORDER BY expires_at DESC LIMIT 1`,
    [projectId, String(taskId), agent, now()],
  );
  if (!lock) {
    return false;
  }
  const result = run(
    db,
    "UPDATE locks SET released_at = ? WHERE id = ? AND agent = ? AND released_at IS NULL",
    [now(), lock.id, agent],
  );
  if (result.changes > 0) {
    insertAudit(db, agent, "lock.release", `lock:${lock.id}`);
  }
  return result.changes > 0;
}

function expireLocks(db: Database, projectId: number) {
  run(
    db,
    "UPDATE locks SET released_at = ? WHERE project_id = ? AND released_at IS NULL AND expires_at <= ?",
    [now(), projectId, now()],
  );
}

function insertAudit(db: Database, agent: string, action: string, target: string) {
  run(db, "INSERT INTO audit(agent, action, target, created_at) VALUES (?, ?, ?, ?)", [
    agent,
    action,
    target,
    now(),
  ]);
}

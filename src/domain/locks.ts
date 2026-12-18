import type { BrainDatabase } from "../db/client";
import { get, run } from "../db/client";
import { BrainRepository } from "../db/repository";

export interface ActiveLocksInput {
  project: string;
  target?: string | undefined;
}

export async function getActiveLocks(brain: BrainDatabase, input: ActiveLocksInput) {
  const repository = new BrainRepository(brain);
  const project = brain.read((db) =>
    get<{ id: number; slug: string }>(db, "SELECT id, slug FROM projects WHERE slug = ?", [
      input.project,
    ]),
  );
  if (!project) {
    throw new Error(`project not found: ${input.project}`);
  }
  const locks = await repository.listActiveLocks(project.id, input.target);
  return {
    project: project.slug,
    locks,
  };
}

export async function acquireLock(
  brain: BrainDatabase,
  input: {
    projectId: number;
    targetType: string;
    target: string;
    agent: string;
    taskId?: number | undefined;
    ttlMs?: number | undefined;
  },
) {
  const repository = new BrainRepository(brain);
  const options: { taskId?: number | null; ttlMs?: number } = {
    taskId: input.taskId ?? null,
  };
  if (input.ttlMs !== undefined) {
    options.ttlMs = input.ttlMs;
  }
  return repository.acquireLock(
    input.projectId,
    input.targetType,
    input.target,
    input.agent,
    options,
  );
}

export async function renewLock(
  brain: BrainDatabase,
  input: {
    projectId: number;
    targetType: string;
    target: string;
    agent: string;
    ttlMs?: number | undefined;
  },
) {
  return acquireLock(brain, input);
}

export async function releaseLock(brain: BrainDatabase, lockId: number, agent: string) {
  const repository = new BrainRepository(brain);
  return repository.releaseLock(lockId, agent);
}

export async function expireLocks(brain: BrainDatabase, projectId: number) {
  return brain.writeTransaction((db) => {
    const now = new Date().toISOString();
    const result = run(
      db,
      "UPDATE locks SET released_at = ? WHERE project_id = ? AND released_at IS NULL AND expires_at <= ?",
      [now, projectId, now],
    );
    return Number(result.changes);
  });
}

export async function expireAllLocks(brain: BrainDatabase) {
  return brain.writeTransaction((db) => {
    const now = new Date().toISOString();
    const result = run(
      db,
      "UPDATE locks SET released_at = ? WHERE released_at IS NULL AND expires_at <= ?",
      [now, now],
    );
    return Number(result.changes);
  });
}

export async function acquireTaskLock(
  brain: BrainDatabase,
  input: {
    projectId: number;
    taskId: number;
    agent: string;
  },
) {
  return acquireLock(brain, {
    projectId: input.projectId,
    targetType: "task",
    target: String(input.taskId),
    agent: input.agent,
    taskId: input.taskId,
  });
}

export async function releaseTaskLock(
  brain: BrainDatabase,
  input: {
    projectId: number;
    taskId: number;
    agent: string;
  },
) {
  const repository = new BrainRepository(brain);
  const activeLocks = await repository.listActiveLocks(input.projectId, String(input.taskId));
  const lock = activeLocks.find(
    (row) =>
      typeof row === "object" &&
      row !== null &&
      (row as { target_type?: unknown }).target_type === "task" &&
      (row as { agent?: unknown }).agent === input.agent,
  ) as { id?: number } | undefined;
  if (!lock?.id) {
    return false;
  }
  return releaseLock(brain, lock.id, input.agent);
}

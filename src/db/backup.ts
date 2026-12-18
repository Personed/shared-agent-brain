import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { BrainDatabase } from "./client";

export interface BackupOptions {
  backupDir: string;
  retain?: number;
  prefix?: string;
}

export interface BackupJobOptions extends BackupOptions {
  intervalMs?: number;
  runImmediately?: boolean;
  onError?: (error: unknown) => void;
}

export async function createBackup(brain: BrainDatabase, options: BackupOptions): Promise<string> {
  const retain = Math.max(1, Math.trunc(options.retain ?? 7));
  const prefix = options.prefix ?? "brain";
  await mkdir(options.backupDir, { recursive: true });

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const destination = join(
    options.backupDir,
    `${prefix}-${timestamp}-${randomUUID().slice(0, 8)}.db`,
  );
  await brain.write((db) => {
    db.query("VACUUM INTO ?").run(destination);
  });
  await pruneBackups(options.backupDir, prefix, retain);
  return destination;
}

export function startBackupJob(brain: BrainDatabase, options: BackupJobOptions): () => void {
  const intervalMs = Math.max(1_000, Math.trunc(options.intervalMs ?? 24 * 60 * 60 * 1_000));
  const reportError = options.onError ?? (() => undefined);
  let running = false;
  let stopped = false;

  const runBackup = async () => {
    if (running || stopped) {
      return;
    }
    running = true;
    try {
      await createBackup(brain, options);
    } catch (error) {
      reportError(error);
    } finally {
      running = false;
    }
  };

  if (options.runImmediately) {
    void runBackup();
  }
  const timer = setInterval(() => {
    void runBackup();
  }, intervalMs);
  timer.unref();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

export async function pruneBackups(backupDir: string, prefix = "brain", retain = 7) {
  const entries = await readdir(backupDir);
  const backups = [];
  for (const entry of entries) {
    if (!entry.startsWith(`${prefix}-`) || !entry.endsWith(".db")) {
      continue;
    }
    const path = join(backupDir, entry);
    const info = await stat(path);
    if (info.isFile()) {
      backups.push({ path, mtimeMs: info.mtimeMs });
    }
  }
  backups.sort(
    (left, right) => right.mtimeMs - left.mtimeMs || right.path.localeCompare(left.path),
  );
  await Promise.all(backups.slice(retain).map((backup) => unlink(backup.path)));
}

export async function verifyBackup(backupPath: string, expectedTableCount = 1) {
  const check = new Database(backupPath, { readonly: true, create: false });
  try {
    const integrity = check.query("PRAGMA integrity_check").get() as {
      integrity_check?: string;
    } | null;
    if (integrity?.integrity_check !== "ok") {
      return false;
    }
    const tables = check
      .query(
        "SELECT count(*) AS count FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
      )
      .get() as { count: number } | null;
    return (tables?.count ?? 0) >= expectedTableCount;
  } finally {
    check.close();
  }
}

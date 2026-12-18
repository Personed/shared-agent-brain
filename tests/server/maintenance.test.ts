import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrainDatabase, get, run } from "../../src/db/client";
import { applyMigrations } from "../../src/db/migrations";
import { createGracefulShutdown, startLockExpirySweep } from "../../src/server/maintenance";

let tempDir: string;
let brain: BrainDatabase;

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "brain-maintenance-test-"));
  brain = new BrainDatabase({ path: join(tempDir, "brain.db"), readConnections: 1 });
  await brain.migrate(applyMigrations);
});

afterEach(async () => {
  rmSync(tempDir, { recursive: true, force: true });
});

test("lock expiry sweep releases expired unreleased locks without touching active locks", async () => {
  const now = Date.now();
  await brain.write((db) => {
    run(db, "INSERT INTO projects(slug) VALUES (?)", ["maintenance-project"]);
    run(
      db,
      "INSERT INTO locks(project_id, target_type, target, agent, expires_at) VALUES (1, 'file', 'expired.ts', 'agent', ?)",
      [new Date(now - 1_000).toISOString()],
    );
    run(
      db,
      "INSERT INTO locks(project_id, target_type, target, agent, expires_at) VALUES (1, 'file', 'active.ts', 'agent', ?)",
      [new Date(now + 60_000).toISOString()],
    );
  });

  const stop = startLockExpirySweep(brain, { intervalMs: 60_000, runImmediately: true });
  try {
    await eventually(async () => {
      const expired = brain.read((db) =>
        get<{ released_at: string | null }>(
          db,
          "SELECT released_at FROM locks WHERE target = 'expired.ts'",
        ),
      );
      expect(expired?.released_at).not.toBeNull();
    });
    const active = brain.read((db) =>
      get<{ released_at: string | null }>(
        db,
        "SELECT released_at FROM locks WHERE target = 'active.ts'",
      ),
    );
    expect(active?.released_at).toBeNull();
  } finally {
    stop();
    await brain.close();
  }
});

test("graceful shutdown drains sync once, closes engine, stops server, and closes database", async () => {
  const calls: string[] = [];
  let drainCount = 0;
  const shutdown = createGracefulShutdown({
    brain,
    server: {
      stop: (closeActiveConnections) => {
        calls.push(`server:${String(closeActiveConnections)}`);
      },
    },
    syncEngine: {
      drain: async () => {
        drainCount += 1;
        calls.push("drain");
      },
      close: () => {
        calls.push("engine-close");
      },
    },
  });

  await Promise.all([shutdown(), shutdown()]);
  expect(drainCount).toBe(1);
  expect(calls).toEqual(["server:false", "drain", "engine-close"]);
});

async function eventually(assertion: () => Promise<void> | void, attempts = 30) {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await assertion();
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  throw lastError;
}

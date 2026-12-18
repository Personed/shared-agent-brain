import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrainDatabase, run } from "../../src/db/client";
import { applyMigrations } from "../../src/db/migrations";
import { type MetricsSnapshot, createMetricsHandler } from "../../src/obs/metrics";
import { createObservabilityRoutes } from "../../src/obs/routes";

let tempDir: string;
let brain: BrainDatabase;

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "brain-metrics-test-"));
  brain = new BrainDatabase({ path: join(tempDir, "brain.db"), readConnections: 1 });
  await brain.migrate(applyMigrations);
});

afterEach(async () => {
  await brain.close();
  rmSync(tempDir, { recursive: true, force: true });
});

test("metrics handler reports memory, queue, sync lag, deliveries, and locks", async () => {
  const now = Date.now();
  await brain.write((db) => {
    run(db, "INSERT INTO projects(slug, repo_full_name) VALUES (?, ?)", ["metrics-project", null]);
    run(db, "INSERT INTO sync_deliveries(delivery_id, received_at, status) VALUES (?, ?, ?)", [
      "queued-delivery",
      new Date(now - 5_000).toISOString(),
      "queued",
    ]);
    run(db, "INSERT INTO sync_deliveries(delivery_id, status) VALUES (?, ?)", [
      "failed-delivery",
      "failed",
    ]);
    run(
      db,
      `INSERT INTO locks(project_id, target_type, target, agent, expires_at)
       VALUES (1, 'file', 'src/a.ts', 'agent-a', ?)`,
      [new Date(now + 60_000).toISOString()],
    );
    run(
      db,
      `INSERT INTO locks(project_id, target_type, target, agent, expires_at)
       VALUES (1, 'file', 'src/b.ts', 'agent-b', ?)`,
      [new Date(now - 60_000).toISOString()],
    );
  });

  const handler = createMetricsHandler({
    brain,
    now: () => now,
    startedAtMs: now - 12_000,
    rssWarningBytes: Number.MAX_SAFE_INTEGER,
    syncEngine: {
      stats: () => ({ depth: 2, active: 1, size: 3, capacity: 100 }),
    },
  });
  const response = await handler();
  expect(response.status).toBe(200);
  const metrics = (await response.json()) as MetricsSnapshot;

  expect(metrics.uptime_seconds).toBe(12);
  expect(metrics.memory.rss_bytes).toBeGreaterThan(0);
  expect(metrics.memory.over_budget).toBe(false);
  expect(metrics.sync_queue).toEqual({ depth: 2, active: 1, size: 3, capacity: 100 });
  expect(metrics.sync_lag_seconds).toBe(5);
  expect(metrics.sync_deliveries).toEqual({ queued: 1, processing: 0, failed: 1 });
  expect(metrics.locks).toEqual({ active: 1, expired_unreleased: 1 });
});

test("metrics handler uses its creation time as the default uptime baseline", async () => {
  let currentTimeMs = 100_000;
  const handler = createMetricsHandler({
    brain,
    now: () => currentTimeMs,
    rssWarningBytes: Number.MAX_SAFE_INTEGER,
  });

  currentTimeMs = 102_500;
  const response = await handler();
  const metrics = (await response.json()) as MetricsSnapshot;
  expect(metrics.uptime_seconds).toBe(2.5);
});

test("observability routes expose GET /metrics and log RSS warning once while over budget", async () => {
  const warnings: string[] = [];
  const logger = {
    debug: () => undefined,
    info: () => undefined,
    warn: (message: string) => {
      warnings.push(message);
    },
    error: () => undefined,
    child: () => logger,
  };
  const routes = createObservabilityRoutes({
    brain,
    logger,
    rssWarningBytes: 1,
  });

  expect(routes).toHaveLength(1);
  expect(routes[0]?.method).toBe("GET");
  expect(routes[0]?.path).toBe("/metrics");
  await routes[0]?.handler(new Request("http://localhost/metrics"));
  await routes[0]?.handler(new Request("http://localhost/metrics"));
  expect(warnings).toEqual(["rss memory budget warning"]);
});

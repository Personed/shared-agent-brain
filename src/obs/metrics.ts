import { type BrainDatabase, all, get } from "../db/client";
import type { Logger } from "./log";

export const DEFAULT_RSS_WARNING_BYTES = 90 * 1024 * 1024;

export interface QueueMetrics {
  depth: number;
  active: number;
  size: number;
  capacity: number;
}

export interface QueueMetricsSource {
  stats(): QueueMetrics;
}

export interface MetricsOptions {
  brain: BrainDatabase;
  syncEngine?: QueueMetricsSource | undefined;
  startedAtMs?: number | undefined;
  rssWarningBytes?: number | undefined;
  logger?: Logger | undefined;
  now?: (() => number) | undefined;
}

export interface MetricsSnapshot {
  timestamp: string;
  uptime_seconds: number;
  memory: {
    rss_bytes: number;
    rss_mb: number;
    heap_used_bytes: number;
    heap_total_bytes: number;
    external_bytes: number;
    rss_warning_bytes: number;
    over_budget: boolean;
  };
  sync_queue: QueueMetrics | null;
  sync_lag_seconds: number | null;
  sync_deliveries: {
    queued: number;
    processing: number;
    failed: number;
  };
  locks: {
    active: number;
    expired_unreleased: number;
  };
}

type DeliveryCountRow = {
  status: "queued" | "processing" | "failed";
  count: number;
};

export function collectMetrics(options: MetricsOptions): MetricsSnapshot {
  const now = options.now?.() ?? Date.now();
  const memory = process.memoryUsage();
  const rssWarningBytes = options.rssWarningBytes ?? DEFAULT_RSS_WARNING_BYTES;
  const startedAt = options.startedAtMs ?? now;

  const snapshot = options.brain.read((db) => {
    const oldestPending = get<{ received_at: string }>(
      db,
      `SELECT received_at FROM sync_deliveries
       WHERE status IN ('queued', 'processing')
       ORDER BY received_at ASC LIMIT 1`,
    );
    const counts = all<DeliveryCountRow>(
      db,
      `SELECT status, COUNT(*) AS count FROM sync_deliveries
       WHERE status IN ('queued', 'processing', 'failed')
       GROUP BY status`,
    );
    const lockCounts = get<{ active: number; expired_unreleased: number }>(
      db,
      `SELECT
         SUM(CASE WHEN released_at IS NULL AND expires_at > ? THEN 1 ELSE 0 END) AS active,
         SUM(CASE WHEN released_at IS NULL AND expires_at <= ? THEN 1 ELSE 0 END) AS expired_unreleased
       FROM locks`,
      [new Date(now).toISOString(), new Date(now).toISOString()],
    );

    const deliveryCounts = {
      queued: 0,
      processing: 0,
      failed: 0,
    };
    for (const row of counts) {
      deliveryCounts[row.status] = row.count;
    }

    const oldestPendingMs = oldestPending ? Date.parse(oldestPending.received_at) : Number.NaN;
    return {
      sync_lag_seconds: Number.isFinite(oldestPendingMs)
        ? Math.max(0, (now - oldestPendingMs) / 1000)
        : null,
      sync_deliveries: deliveryCounts,
      locks: {
        active: lockCounts?.active ?? 0,
        expired_unreleased: lockCounts?.expired_unreleased ?? 0,
      },
    };
  });

  return {
    timestamp: new Date(now).toISOString(),
    uptime_seconds: Math.max(0, (now - startedAt) / 1000),
    memory: {
      rss_bytes: memory.rss,
      rss_mb: Math.round((memory.rss / 1024 / 1024) * 10) / 10,
      heap_used_bytes: memory.heapUsed,
      heap_total_bytes: memory.heapTotal,
      external_bytes: memory.external,
      rss_warning_bytes: rssWarningBytes,
      over_budget: memory.rss > rssWarningBytes,
    },
    sync_queue: options.syncEngine?.stats() ?? null,
    ...snapshot,
  };
}

export function createMetricsHandler(options: MetricsOptions) {
  let warningActive = false;
  const startedAtMs = options.startedAtMs ?? options.now?.() ?? Date.now();
  return async (): Promise<Response> => {
    const metrics = collectMetrics({ ...options, startedAtMs });
    if (metrics.memory.over_budget && !warningActive) {
      options.logger?.warn("rss memory budget warning", {
        rssBytes: metrics.memory.rss_bytes,
        rssWarningBytes: metrics.memory.rss_warning_bytes,
      });
      warningActive = true;
    } else if (!metrics.memory.over_budget) {
      warningActive = false;
    }
    return Response.json(metrics);
  };
}

export function startMemoryMonitor(options: {
  logger: Logger;
  rssWarningBytes?: number | undefined;
  intervalMs?: number | undefined;
  now?: (() => number) | undefined;
}) {
  const threshold = options.rssWarningBytes ?? DEFAULT_RSS_WARNING_BYTES;
  let warningActive = false;
  const check = () => {
    const rss = process.memoryUsage().rss;
    if (rss > threshold && !warningActive) {
      options.logger.warn("rss memory budget warning", {
        rssBytes: rss,
        rssWarningBytes: threshold,
      });
      warningActive = true;
    } else if (rss <= threshold) {
      warningActive = false;
    }
  };
  check();
  const timer = setInterval(check, options.intervalMs ?? 30_000);
  timer.unref();
  return () => clearInterval(timer);
}

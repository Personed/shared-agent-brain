import type { BrainDatabase } from "../db/client";
import { expireAllLocks } from "../domain/locks";
import type { Logger } from "../obs/log";

export interface DrainableSyncEngine {
  drain(): Promise<void>;
  close(): void;
}

export interface StoppableHttpServer {
  stop(closeActiveConnections?: boolean): void;
}

export function startLockExpirySweep(
  brain: BrainDatabase,
  options: {
    intervalMs?: number | undefined;
    runImmediately?: boolean | undefined;
    logger?: Logger | undefined;
  } = {},
) {
  let running = false;
  const sweep = async () => {
    if (running) {
      return;
    }
    running = true;
    try {
      const expired = await expireAllLocks(brain);
      if (expired > 0) {
        options.logger?.info("expired advisory locks swept", { expired });
      }
    } catch (error) {
      options.logger?.error("lock expiry sweep failed", { error });
    } finally {
      running = false;
    }
  };

  if (options.runImmediately ?? true) {
    void sweep();
  }
  const timer = setInterval(() => {
    void sweep();
  }, options.intervalMs ?? 60_000);
  timer.unref();
  return () => clearInterval(timer);
}

export async function gracefulShutdown(options: {
  brain: BrainDatabase;
  server?: StoppableHttpServer | undefined;
  syncEngine?: DrainableSyncEngine | undefined;
  logger?: Logger | undefined;
  drainTimeoutMs?: number | undefined;
}) {
  options.logger?.info("graceful shutdown started");
  options.server?.stop(false);

  if (options.syncEngine) {
    try {
      await withTimeout(options.syncEngine.drain(), options.drainTimeoutMs ?? 10_000);
    } catch (error) {
      options.logger?.error("sync queue drain timed out or failed", { error });
    } finally {
      options.syncEngine.close();
    }
  }

  await options.brain.close();
  options.logger?.info("graceful shutdown finished");
}

export function createGracefulShutdown(options: Parameters<typeof gracefulShutdown>[0]) {
  let shutdownPromise: Promise<void> | undefined;
  return () => {
    shutdownPromise ??= gracefulShutdown(options);
    return shutdownPromise;
  };
}

async function withTimeout(promise: Promise<void>, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("operation timed out")), timeoutMs);
        timer.unref();
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

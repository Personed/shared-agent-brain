import { readFile } from "node:fs/promises";
import { BrainDatabase } from "../db/client";
import { applyMigrations } from "../db/migrations";
import { createLogger } from "../obs/log";
import { GitHubSyncEngine } from "./engine";
import { GitHubClient } from "./github";
import type { WebhookOutcome } from "./webhook";

export async function replayWebhookPayload(options: {
  engine: GitHubSyncEngine;
  payloadFile: string;
  deliveryId?: string;
}): Promise<WebhookOutcome> {
  const rawBody = await readFile(options.payloadFile, "utf8");
  const outcome = await options.engine.receive({
    deliveryId: options.deliveryId ?? `replay-${Date.now()}`,
    eventType: "push",
    rawBody,
  });
  await options.engine.drain();
  return outcome;
}

if (import.meta.main) {
  const [payloadFile] = process.argv.slice(2);
  if (!payloadFile) {
    console.error("usage: bun run src/sync/replay.ts <push-payload.json> [delivery-id]");
    process.exit(1);
  }

  const logger = createLogger();
  const brain = new BrainDatabase({ path: process.env.DB_PATH ?? "./brain.db" });
  try {
    await brain.migrate(applyMigrations);
    const engine = new GitHubSyncEngine({
      brain,
      github: new GitHubClient({
        ...(process.env.GITHUB_TOKEN ? { token: process.env.GITHUB_TOKEN } : {}),
        ...(process.env.GITHUB_API_BASE_URL ? { apiBaseUrl: process.env.GITHUB_API_BASE_URL } : {}),
      }),
      repoAllowlist: (process.env.REPO_ALLOWLIST ?? "")
        .split(",")
        .map((repo) => repo.trim())
        .filter(Boolean),
      logger,
    });
    const outcome = await replayWebhookPayload({
      engine,
      payloadFile,
      ...(process.argv[3] ? { deliveryId: process.argv[3] } : {}),
    });
    logger.info("webhook replay finished", outcome.body);
    process.exitCode = outcome.status >= 400 ? 1 : 0;
  } finally {
    await brain.close();
  }
}

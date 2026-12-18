import { loadConfig } from "./config";
import { startBackupJob } from "./db/backup";
import { BrainDatabase } from "./db/client";
import { applyMigrations } from "./db/migrations";
import { BrainRepository } from "./db/repository";
import { ensureVectorIndex } from "./db/vec";
import { createEmbeddingRuntime, vectorOptions } from "./domain/embeddings";
import { createLogger, newRequestId } from "./obs/log";
import { startMemoryMonitor } from "./obs/metrics";
import { createObservabilityRoutes } from "./obs/routes";
import { type AdditionalRoute, startHttpServer } from "./server/http";
import { createGracefulShutdown, startLockExpirySweep } from "./server/maintenance";
import { GitHubSyncEngine } from "./sync/engine";
import { GitHubClient } from "./sync/github";
import { createGitHubWebhookHandler } from "./sync/webhook";

const config = loadConfig();
const logger = createLogger({ level: config.logLevel });
const brain = new BrainDatabase({ path: config.dbPath });

await brain.migrate(applyMigrations);
const embedding = createEmbeddingRuntime({
  enabled: config.enableEmbeddings,
  apiKey: config.embeddingApiKey,
  model: config.embeddingModel,
  dimensions: config.embeddingDimensions,
  baseUrl: config.embeddingBaseUrl,
  timeoutMs: config.embeddingTimeoutMs,
  batchSize: config.embeddingBatchSize,
  maxInputChars: config.embeddingMaxInputChars,
  logger: logger.child({ component: "embeddings" }),
});
if (embedding) {
  await brain.writeTransaction((db) => {
    ensureVectorIndex(db, vectorOptions(embedding));
  });
}
const repository = new BrainRepository(brain, embedding);

const additionalRoutes: AdditionalRoute[] = [];
let syncEngine: GitHubSyncEngine | undefined;

if (config.githubWebhookSecret) {
  syncEngine = new GitHubSyncEngine({
    brain,
    repository,
    github: new GitHubClient({ token: config.githubToken }),
    repoAllowlist: config.repoAllowlist,
    logger: logger.child({ component: "github-sync" }),
  });
  additionalRoutes.push({
    method: "POST",
    path: "/webhooks/github",
    handler: createGitHubWebhookHandler(syncEngine, config.githubWebhookSecret),
  });
  if (config.repoAllowlist.length === 0) {
    logger.warn("github repo allowlist is empty; all push events will be ignored");
  }
} else {
  logger.warn("github webhook sync disabled: GITHUB_WEBHOOK_SECRET is not configured");
}

additionalRoutes.push(
  ...createObservabilityRoutes({
    brain,
    syncEngine,
    logger: logger.child({ component: "metrics" }),
  }),
);

const server = startHttpServer({
  brain,
  tokenHashes: config.agentTokenHashes,
  additionalRoutes,
  embedding,
  port: config.port,
});

const stopMemoryMonitor = startMemoryMonitor({
  logger: logger.child({ component: "memory-monitor" }),
});
const stopLockExpirySweep = startLockExpirySweep(brain, {
  logger: logger.child({ component: "lock-expiry-sweep" }),
});
const stopBackupJob = startBackupJob(brain, {
  backupDir: config.backupDir,
  retain: 7,
  runImmediately: true,
  onError: (error) => logger.error("backup job failed", { error }),
});

logger.info("shared-agent-brain initialized", {
  requestId: newRequestId(),
  dbPath: config.dbPath,
  port: server.port,
  embeddingsEnabled: config.enableEmbeddings,
  configuredAgentCount: config.agentTokenHashes.length,
  backupDir: config.backupDir,
});

const shutdownCore = createGracefulShutdown({
  brain,
  server,
  syncEngine,
  logger,
  drainTimeoutMs: 10_000,
});
let shutdownPromise: Promise<void> | undefined;

function shutdown() {
  shutdownPromise ??= (async () => {
    stopMemoryMonitor();
    stopLockExpirySweep();
    stopBackupJob();
    await shutdownCore();
    process.exit(0);
  })();
  void shutdownPromise;
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

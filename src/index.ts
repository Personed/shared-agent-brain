import { loadConfig } from "./config";
import { BrainDatabase } from "./db/client";
import { applyMigrations } from "./db/migrations";
import { createLogger, newRequestId } from "./obs/log";
import { type AdditionalRoute, startHttpServer } from "./server/http";
import { GitHubSyncEngine } from "./sync/engine";
import { GitHubClient } from "./sync/github";
import { createGitHubWebhookHandler } from "./sync/webhook";

const config = loadConfig();
const logger = createLogger({ level: config.logLevel });
const brain = new BrainDatabase({ path: config.dbPath });

await brain.migrate(applyMigrations);

const additionalRoutes: AdditionalRoute[] = [];
let syncEngine: GitHubSyncEngine | undefined;

if (config.githubWebhookSecret) {
  syncEngine = new GitHubSyncEngine({
    brain,
    github: new GitHubClient({ token: config.githubToken }),
    repoAllowlist: config.repoAllowlist,
    logger: logger.child({ component: "github-sync" }),
  });
  additionalRoutes.push({
    method: "POST",
    path: "/webhooks/github",
    handler: createGitHubWebhookHandler(syncEngine, config.githubWebhookSecret),
  });
} else {
  logger.warn("github webhook sync disabled: GITHUB_WEBHOOK_SECRET is not configured");
}

const server = startHttpServer({
  brain,
  tokenHashes: config.agentTokenHashes,
  additionalRoutes,
  port: config.port,
});

logger.info("shared-agent-brain initialized", {
  requestId: newRequestId(),
  dbPath: config.dbPath,
  port: server.port,
  embeddingsEnabled: config.enableEmbeddings,
  agentTokensConfigured: config.agentTokenHashes.length,
});

async function shutdown() {
  logger.info("shared-agent-brain shutting down");
  server.stop(true);
  if (syncEngine) {
    await syncEngine.drain();
    syncEngine.close();
  }
  await brain.close();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

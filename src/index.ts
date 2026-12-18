import { loadConfig } from "./config";
import { BrainDatabase } from "./db/client";
import { applyMigrations } from "./db/migrations";
import { createLogger, newRequestId } from "./obs/log";
import { startHttpServer } from "./server/http";

const config = loadConfig();
const logger = createLogger({ level: config.logLevel });
const brain = new BrainDatabase({ path: config.dbPath });

await brain.migrate(applyMigrations);

const server = startHttpServer({
  brain,
  tokenHashes: config.agentTokenHashes,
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
  await brain.close();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "../config";
import { BrainDatabase } from "../db/client";
import { applyMigrations } from "../db/migrations";
import { ensureVectorIndex } from "../db/vec";
import { type EmbeddingRuntime, createEmbeddingRuntime, vectorOptions } from "../domain/embeddings";
import { createBrainMcpServer } from "../mcp/server";
import { createLogger } from "../obs/log";

export async function startStdioServer(brain: BrainDatabase, embedding?: EmbeddingRuntime) {
  const server = createBrainMcpServer(brain, embedding);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  return server;
}

if (import.meta.main) {
  const config = loadConfig();
  const brain = new BrainDatabase({ path: config.dbPath });
  await brain.migrate(applyMigrations);
  const logger = createLogger({ level: config.logLevel });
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
    await brain.writeTransaction((db) => ensureVectorIndex(db, vectorOptions(embedding)));
  }
  await startStdioServer(brain, embedding);
  console.error("shared-agent-brain stdio server started");

  const shutdown = () => {
    void brain.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "../config";
import { BrainDatabase } from "../db/client";
import { applyMigrations } from "../db/migrations";
import { createBrainMcpServer } from "../mcp/server";

export async function startStdioServer(brain: BrainDatabase) {
  const server = createBrainMcpServer(brain);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  return server;
}

if (import.meta.main) {
  const config = loadConfig();
  const brain = new BrainDatabase({ path: config.dbPath });
  await brain.migrate(applyMigrations);
  await startStdioServer(brain);
  console.error("shared-agent-brain stdio server started");

  const shutdown = () => {
    void brain.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

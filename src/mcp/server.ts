import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BrainDatabase } from "../db/client";
import type { EmbeddingRuntime } from "../domain/embeddings";
import { registerBrainTools } from "./registry";

export function createBrainMcpServer(brain: BrainDatabase, embedding?: EmbeddingRuntime) {
  const server = new McpServer({
    name: "shared-agent-brain",
    version: "0.1.0",
  });
  registerBrainTools(server, brain, embedding);
  return server;
}

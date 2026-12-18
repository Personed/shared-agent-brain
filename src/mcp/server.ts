import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BrainDatabase } from "../db/client";
import { registerBrainTools } from "./registry";

export function createBrainMcpServer(brain: BrainDatabase) {
  const server = new McpServer({
    name: "shared-agent-brain",
    version: "0.1.0",
  });
  registerBrainTools(server, brain);
  return server;
}

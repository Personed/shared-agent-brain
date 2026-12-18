import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BrainDatabase } from "../db/client";
import { registerGetActiveLocksTool } from "./tools/getActiveLocks";
import { registerGetProjectContextTool } from "./tools/getProjectContext";
import { registerRecordCheckpointTool } from "./tools/recordCheckpoint";
import { registerRememberDecisionTool } from "./tools/rememberDecision";
import { registerUpdateTaskStatusTool } from "./tools/updateTaskStatus";

export function registerBrainTools(server: McpServer, brain: BrainDatabase) {
  registerRememberDecisionTool(server, brain);
  registerRecordCheckpointTool(server, brain);
  registerGetActiveLocksTool(server, brain);
  registerUpdateTaskStatusTool(server, brain);
  registerGetProjectContextTool(server, brain);
}

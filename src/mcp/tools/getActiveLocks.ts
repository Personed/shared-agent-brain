import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod/v4";
import type { BrainDatabase } from "../../db/client";
import { getActiveLocks } from "../../domain/locks";
import { jsonToolResult } from "./result";

export function registerGetActiveLocksTool(server: McpServer, brain: BrainDatabase) {
  server.registerTool(
    "get_active_locks",
    {
      title: "List active advisory locks",
      description:
        "List non-expired advisory locks for a project, optionally filtered to one file, symbol, or task target. Call before editing shared files or changing task state; locks are advisory, so a conflict returns holder/expiry information rather than forcing writes to fail.",
      inputSchema: {
        project: z.string().min(1).describe("Project slug"),
        target: z.string().optional().describe("Optional exact target path, symbol, or task id"),
      },
      outputSchema: {
        project: z.string(),
        locks: z.array(z.record(z.string(), z.unknown())),
      },
    },
    async (input) => jsonToolResult(await getActiveLocks(brain, input)),
  );
}

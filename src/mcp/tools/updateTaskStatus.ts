import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod/v4";
import type { BrainDatabase } from "../../db/client";
import { updateTaskStatus } from "../../domain/tasks";
import { jsonToolResult } from "./result";

export function registerUpdateTaskStatusTool(server: McpServer, brain: BrainDatabase) {
  server.registerTool(
    "update_task_status",
    {
      title: "Update task status",
      description:
        "Transition a project task through todo → in_progress → review → done, with in_progress ↔ blocked and non-done states allowed back to todo. Moving to in_progress creates or renews an advisory task lock for the agent; every valid transition writes task_events and audit rows. Invalid transitions fail instead of silently mutating state.",
      inputSchema: {
        project: z.string().min(1).describe("Project slug"),
        task_id: z.number().int().positive().describe("Numeric task id"),
        status: z
          .enum(["todo", "in_progress", "blocked", "review", "done"])
          .describe("Target task status"),
        agent: z.string().optional().describe("Agent or tool performing the transition"),
        note: z.string().optional().describe("Optional transition note recorded in task_events"),
      },
      outputSchema: {
        task_id: z.number().int().positive(),
        project: z.string(),
        from_status: z.enum(["todo", "in_progress", "blocked", "review", "done"]),
        to_status: z.enum(["todo", "in_progress", "blocked", "review", "done"]),
        lock: z.unknown(),
      },
    },
    async (input) => jsonToolResult(await updateTaskStatus(brain, input)),
  );
}

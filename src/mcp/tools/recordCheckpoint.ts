import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod/v4";
import type { BrainDatabase } from "../../db/client";
import { recordCheckpoint } from "../../domain/checkpoints";
import type { EmbeddingRuntime } from "../../domain/embeddings";
import { jsonToolResult } from "./result";

export function registerRecordCheckpointTool(
  server: McpServer,
  brain: BrainDatabase,
  embedding?: EmbeddingRuntime,
) {
  server.registerTool(
    "record_checkpoint",
    {
      title: "Record agent checkpoint",
      description:
        "Record what an agent just finished, which files it touched, and what should happen next. Call before ending a session, before handing work to another agent, or after a meaningful milestone so the next agent can resume without re-reading the whole project.",
      inputSchema: {
        project: z.string().min(1).describe("Project slug"),
        agent: z.string().min(1).describe("Agent or tool recording the checkpoint"),
        summary: z.string().min(1).describe("Concise summary of completed work"),
        files_touched: z
          .array(z.string())
          .optional()
          .describe("Important files created or modified"),
        next_steps: z.string().optional().describe("Immediate next actions for the next agent"),
        branch: z.string().optional().describe("Git branch associated with the work"),
        commit: z.string().optional().describe("Commit SHA associated with the checkpoint"),
      },
      outputSchema: {
        checkpoint_id: z.number().int().positive(),
        project: z.string(),
      },
    },
    async (input) => jsonToolResult(await recordCheckpoint(brain, input, embedding)),
  );
}

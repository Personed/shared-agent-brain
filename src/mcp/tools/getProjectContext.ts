import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod/v4";
import type { BrainDatabase } from "../../db/client";
import { getProjectContext } from "../../domain/context";
import type { EmbeddingRuntime } from "../../domain/embeddings";
import { jsonToolResult } from "./result";

export function registerGetProjectContextTool(
  server: McpServer,
  brain: BrainDatabase,
  embedding?: EmbeddingRuntime,
) {
  server.registerTool(
    "get_project_context",
    {
      title: "Get compact project context",
      description:
        "Fetch the shared project bundle before starting work: recent decisions, checkpoints, active advisory locks, open tasks, recent architecture changes, and optional full-text search hits. Results are ranked and truncated to max_tokens; the markdown field is optimized for direct inclusion in an agent prompt.",
      inputSchema: {
        project: z.string().min(1).describe("Project slug"),
        scope: z
          .enum(["all", "decisions", "checkpoints", "locks", "tasks", "architecture"])
          .optional()
          .describe("Optional section restriction; defaults to all"),
        query: z
          .string()
          .optional()
          .describe(
            "Optional FTS query across decisions, checkpoints, symbols, and architecture entries",
          ),
        max_tokens: z
          .number()
          .int()
          .positive()
          .max(8000)
          .optional()
          .describe("Token budget, default 2000; lowest-priority sections truncate first"),
      },
      outputSchema: {
        project: z.record(z.string(), z.unknown()),
        decisions: z.array(z.unknown()),
        checkpoints: z.array(z.unknown()),
        active_locks: z.array(z.unknown()),
        open_tasks: z.array(z.unknown()),
        architecture_log: z.array(z.unknown()),
        search_results: z.array(z.unknown()),
        markdown: z.string(),
      },
    },
    async (input) =>
      jsonToolResult(
        await getProjectContext(
          brain,
          {
            project: input.project,
            scope: input.scope,
            query: input.query,
            maxTokens: input.max_tokens,
          },
          embedding,
        ),
      ),
  );
}

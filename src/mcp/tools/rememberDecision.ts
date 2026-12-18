import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod/v4";
import type { BrainDatabase } from "../../db/client";
import { rememberDecision } from "../../domain/decisions";
import type { EmbeddingRuntime } from "../../domain/embeddings";
import { jsonToolResult } from "./result";

export function registerRememberDecisionTool(
  server: McpServer,
  brain: BrainDatabase,
  embedding?: EmbeddingRuntime,
) {
  server.registerTool(
    "remember_decision",
    {
      title: "Remember an architecture decision",
      description:
        "Persist an append-only architecture or implementation decision for a project. Call this when you make a durable decision another agent must not re-litigate. Corrections should create a new decision and pass supersedes_id; existing rows are immutable. Returns the decision id.",
      inputSchema: {
        project: z.string().min(1).describe("Project slug, for example shared-agent-brain"),
        title: z.string().min(1).describe("Short decision title"),
        decision: z.string().min(1).describe("The decision that was chosen"),
        rationale: z.string().min(1).describe("Why this decision was chosen"),
        alternatives: z.string().optional().describe("Alternatives considered and rejected"),
        tags: z.array(z.string()).optional().describe("Small tags for later filtering/search"),
        refs: z
          .array(z.string())
          .optional()
          .describe("URLs, file paths, PRs, or commit references"),
        supersedes_id: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Decision id superseded by this one"),
        agent: z.string().optional().describe("Agent or tool recording the decision"),
      },
      outputSchema: {
        decision_id: z.number().int().positive(),
        project: z.string(),
        supersedes_id: z.number().int().positive().nullable(),
      },
    },
    async (input) => jsonToolResult(await rememberDecision(brain, input, embedding)),
  );
}

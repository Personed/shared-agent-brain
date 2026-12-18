import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { BrainDatabase, get, run } from "../../src/db/client";
import { applyMigrations } from "../../src/db/migrations";
import { sha256Hex } from "../../src/server/auth";
import { startHttpServer } from "../../src/server/http";

const token = "contract-test-token";
let tempDir: string;
let brain: BrainDatabase;
let server: ReturnType<typeof startHttpServer>;
let client: Client;

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "brain-mcp-contract-"));
  brain = new BrainDatabase({ path: join(tempDir, "brain.db"), readConnections: 1 });
  await brain.migrate(applyMigrations);
  server = startHttpServer({
    brain,
    tokenHashes: [sha256Hex(token)],
    port: 0,
    hostname: "127.0.0.1",
  });
  client = new Client({ name: "contract-test-client", version: "0.1.0" });
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${server.port}/mcp`),
    {
      requestInit: {
        headers: {
          authorization: `Bearer ${token}`,
        },
      },
    },
  );
  await client.connect(transport);
});

afterEach(async () => {
  await client.close();
  server.stop(true);
  await brain.close();
  rmSync(tempDir, { recursive: true, force: true });
});

test("requires bearer auth for MCP endpoint but not healthz", async () => {
  const health = await fetch(`http://127.0.0.1:${server.port}/healthz`);
  expect(health.status).toBe(200);

  const unauthorized = await fetch(`http://127.0.0.1:${server.port}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  expect(unauthorized.status).toBe(401);
});

test("lists the five core tools with input schemas and agent-oriented descriptions", async () => {
  const result = await client.listTools();
  const tools = Object.fromEntries(result.tools.map((tool) => [tool.name, tool]));
  expect(Object.keys(tools).sort()).toEqual([
    "get_active_locks",
    "get_project_context",
    "record_checkpoint",
    "remember_decision",
    "update_task_status",
  ]);
  for (const tool of Object.values(tools)) {
    expect(tool.description?.length).toBeGreaterThan(40);
    expect(tool.inputSchema.type).toBe("object");
    expect(Object.keys(tool.inputSchema.properties ?? {})).toContain("project");
  }
  expect(Object.keys(tools.update_task_status?.inputSchema.properties ?? {})).toContain("status");
  expect(Object.keys(tools.get_project_context?.inputSchema.properties ?? {})).toContain(
    "max_tokens",
  );
});

test("get_project_context scopes FTS hits to the requested project", async () => {
  await client.callTool({
    name: "remember_decision",
    arguments: {
      project: "other-project",
      title: "Other project decision",
      decision: "uniquecrossprojectsearchterm must not leak",
      rationale: "project isolation",
      agent: "contract-agent",
    },
  });

  await client.callTool({
    name: "remember_decision",
    arguments: {
      project: "contract-project",
      title: "Target project decision",
      decision: "ordinary local decision",
      rationale: "target project exists",
      agent: "contract-agent",
    },
  });

  const context = await client.callTool({
    name: "get_project_context",
    arguments: {
      project: "contract-project",
      query: "uniquecrossprojectsearchterm",
    },
  });
  expect((context.structuredContent as { search_results?: unknown[] }).search_results).toHaveLength(
    0,
  );
});

test("MCP tools write and query hybrid embeddings when configured", async () => {
  await client.close();
  server.stop(true);
  const embedding = {
    dimensions: 2,
    provider: {
      model: "contract-embedding-model",
      dimensions: 2,
      embed: async (texts: string[]) => texts.map(() => [1, 0]),
    },
  };
  server = startHttpServer({
    brain,
    tokenHashes: [sha256Hex(token)],
    embedding,
    port: 0,
    hostname: "127.0.0.1",
  });
  client = new Client({ name: "contract-embedding-client", version: "0.1.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`), {
      requestInit: {
        headers: {
          authorization: `Bearer ${token}`,
        },
      },
    }),
  );

  await client.callTool({
    name: "remember_decision",
    arguments: {
      project: "embedding-contract-project",
      title: "Semantic memory decision",
      decision: "semantic memory uses remote vectors",
      rationale: "contract coverage",
      agent: "contract-agent",
    },
  });

  const context = await client.callTool({
    name: "get_project_context",
    arguments: {
      project: "embedding-contract-project",
      query: "zzzzwithoutftsmatch",
    },
  });
  const results = (context.structuredContent as { search_results?: Array<Record<string, unknown>> })
    .search_results;
  expect(results?.length).toBeGreaterThan(0);
  expect(results?.[0]).toMatchObject({ kind: "decision", ftsScore: null });
  expect(results?.[0]?.vectorScore).toBe(1);
});

test("calls each core tool through MCP and returns structured contract payloads", async () => {
  const decision = await client.callTool({
    name: "remember_decision",
    arguments: {
      project: "contract-project",
      title: "Use SQLite",
      decision: "Store shared state in SQLite",
      rationale: "Small memory footprint and simple deployment",
      tags: ["storage"],
      agent: "contract-agent",
    },
  });
  expect(decision.structuredContent).toMatchObject({
    project: "contract-project",
    supersedes_id: null,
  });
  expect(typeof (decision.structuredContent as { decision_id?: number }).decision_id).toBe(
    "number",
  );

  const checkpoint = await client.callTool({
    name: "record_checkpoint",
    arguments: {
      project: "contract-project",
      agent: "contract-agent",
      summary: "MCP contract test checkpoint",
      files_touched: ["src/server/http.ts"],
      next_steps: "Continue implementation",
    },
  });
  expect(checkpoint.structuredContent).toMatchObject({ project: "contract-project" });
  expect(typeof (checkpoint.structuredContent as { checkpoint_id?: number }).checkpoint_id).toBe(
    "number",
  );

  await brain.write((db) => {
    const project = get<{ id: number }>(db, "SELECT id FROM projects WHERE slug = ?", [
      "contract-project",
    ]);
    if (!project) {
      throw new Error("contract project missing");
    }
    run(db, "INSERT INTO tasks(project_id, key, title, status) VALUES (?, ?, ?, ?)", [
      project.id,
      "contract-task",
      "Contract task",
      "todo",
    ]);
  });

  const transition = await client.callTool({
    name: "update_task_status",
    arguments: {
      project: "contract-project",
      task_id: 1,
      status: "in_progress",
      agent: "contract-agent",
      note: "starting",
    },
  });
  expect(transition.structuredContent).toMatchObject({
    task_id: 1,
    from_status: "todo",
    to_status: "in_progress",
  });

  const locks = await client.callTool({
    name: "get_active_locks",
    arguments: {
      project: "contract-project",
      target: "1",
    },
  });
  expect((locks.structuredContent as { locks?: unknown[] }).locks?.length).toBe(1);

  const context = await client.callTool({
    name: "get_project_context",
    arguments: {
      project: "contract-project",
      query: "SQLite",
      max_tokens: 1200,
    },
  });
  const structured = context.structuredContent as {
    decisions?: unknown[];
    checkpoints?: unknown[];
    active_locks?: unknown[];
    open_tasks?: unknown[];
    search_results?: unknown[];
    markdown?: string;
  };
  expect(structured.decisions?.length).toBe(1);
  expect(structured.checkpoints?.length).toBe(1);
  expect(structured.active_locks?.length).toBe(1);
  expect(structured.open_tasks?.length).toBe(1);
  expect(structured.search_results?.length).toBeGreaterThan(0);
  expect(structured.markdown).toContain("# Project context: contract-project");

  const eventCount = brain.read((db) =>
    get<{ count: number }>(db, "SELECT COUNT(*) AS count FROM task_events WHERE task_id = 1"),
  );
  expect(eventCount?.count).toBe(1);
});

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrainDatabase, all } from "../../src/db/client";
import { applyMigrations } from "../../src/db/migrations";
import { BrainRepository } from "../../src/db/repository";
import { searchVectorIndex } from "../../src/db/vec";
import { getProjectContext } from "../../src/domain/context";
import type { EmbeddingRuntime } from "../../src/domain/embeddings";
import type { Logger } from "../../src/obs/log";

let dir: string;
let brain: BrainDatabase;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "brain-embedding-wiring-"));
  brain = new BrainDatabase({ path: join(dir, "brain.db"), readConnections: 1 });
  await brain.migrate(applyMigrations);
});

afterEach(async () => {
  await brain.close();
  await rm(dir, { recursive: true, force: true });
});

function runtime(
  embed: (texts: string[]) => Promise<number[][]>,
  logger?: Logger,
): EmbeddingRuntime {
  return {
    dimensions: 2,
    provider: {
      model: "test-embedding-model",
      dimensions: 2,
      embed,
    },
    logger,
  };
}

function unitEmbeddings(texts: string[]) {
  return Promise.resolve(texts.map(() => [1, 0]));
}

describe("embedding wiring", () => {
  test("indexes decisions, checkpoints, architecture entries, and symbols with aligned rowids", async () => {
    const repository = new BrainRepository(brain, runtime(unitEmbeddings));
    const project = await repository.ensureProject("embedding-project");

    const decisionId = await repository.addDecision({
      projectId: project.id,
      title: "Use vectors",
      decision: "Semantic search uses remote embeddings",
      rationale: "FTS misses synonyms",
    });
    const checkpointId = await repository.addCheckpoint({
      projectId: project.id,
      agent: "test-agent",
      summary: "Indexed semantic memory",
    });
    const architectureId = await repository.addArchitectureLog({
      projectId: project.id,
      sha: "sha1",
      path: "docs/ARCHITECTURE.md",
      change: "modified",
      summary: "Documented semantic memory",
    });
    const symbols = await repository.replaceFileSymbols(
      project.id,
      "src/index.ts",
      "sha1",
      "typescript",
      [
        { name: "semanticTarget", kind: "function", lineStart: 1, lineEnd: 5 },
        { name: "otherSymbol", kind: "function", lineStart: 7, lineEnd: 10 },
      ],
    );

    const rows = await brain.write((db) =>
      all<{ kind: string; ref_id: string; project_id: number; aligned: number }>(
        db,
        `SELECT v.kind, v.ref_id, v.project_id,
                CASE WHEN m.kind = v.kind AND m.ref_id = v.ref_id THEN 1 ELSE 0 END AS aligned
         FROM search_vec v
         JOIN search_fts_map m ON m.rowid = v.rowid
         ORDER BY v.kind, v.ref_id`,
      ),
    );
    expect(rows).toHaveLength(5);
    expect(rows.every((row) => row.aligned === 1)).toBe(true);
    expect(rows.every((row) => row.project_id === project.id)).toBe(true);
    expect(rows.map((row) => `${row.kind}:${row.ref_id}`)).toEqual(
      expect.arrayContaining([
        `decision:${decisionId}`,
        `checkpoint:${checkpointId}`,
        `architecture:${architectureId}`,
        `symbol:${symbols.symbolIds[0]}`,
        `symbol:${symbols.symbolIds[1]}`,
      ]),
    );

    const hits = brain.read((db) =>
      searchVectorIndex(db, [1, 0], {
        enabled: true,
        dimensions: 2,
        projectId: project.id,
        limit: 10,
      }),
    );
    expect(hits).toHaveLength(5);

    await repository.replaceFileSymbols(project.id, "src/index.ts", "sha2", "typescript", [
      { name: "replacementSymbol", kind: "function", lineStart: 1, lineEnd: 4 },
    ]);
    const remainingSymbols = await brain.write((db) =>
      all<{ ref_id: string }>(
        db,
        "SELECT ref_id FROM search_vec WHERE kind = 'symbol' ORDER BY ref_id",
      ),
    );
    expect(remainingSymbols).toHaveLength(1);
    const replacementRows = await brain.write((db) =>
      all<{ title: string }>(
        db,
        `SELECT m.title FROM search_vec v
         JOIN search_fts_map m ON m.rowid = v.rowid
         WHERE v.kind = 'symbol'`,
      ),
    );
    expect(replacementRows[0]?.title).toBe("function replacementSymbol");
  });

  test("includes decision and checkpoint titles in embedding inputs", async () => {
    const embeddedTexts: string[] = [];
    const embedding = runtime(async (texts) => {
      embeddedTexts.push(...texts);
      return unitEmbeddings(texts);
    });
    const repository = new BrainRepository(brain, embedding);
    const project = await repository.ensureProject("embedding-content-project");

    await repository.addDecision({
      projectId: project.id,
      title: "Choose hybrid retrieval",
      decision: "Use FTS plus vectors",
      rationale: "Exact and semantic recall differ",
    });
    await repository.addCheckpoint({
      projectId: project.id,
      agent: "memory-agent",
      summary: "Hybrid retrieval wired",
    });

    expect(embeddedTexts[0]).toContain("Choose hybrid retrieval");
    expect(embeddedTexts[1]).toContain("Checkpoint by memory-agent");
  });

  test("batches architecture log embedding generation and preserves row alignment", async () => {
    const batchSizes: number[] = [];
    const embedding = runtime(async (texts) => {
      batchSizes.push(texts.length);
      return unitEmbeddings(texts);
    });
    const repository = new BrainRepository(brain, embedding);
    const project = await repository.ensureProject("architecture-batch-project");

    const ids = await repository.addArchitectureLogs([
      {
        projectId: project.id,
        sha: "sha1",
        path: "docs/ARCHITECTURE.md",
        change: "modified",
        summary: "Documented memory architecture",
      },
      {
        projectId: project.id,
        sha: "sha1",
        path: "docs/adr/0001-search.md",
        change: "added",
        summary: "Documented hybrid search",
      },
    ]);

    expect(ids).toHaveLength(2);
    expect(batchSizes).toEqual([2]);
    const rows = await brain.write((db) =>
      all<{ ref_id: string; aligned: number }>(
        db,
        `SELECT v.ref_id,
                CASE WHEN m.kind = v.kind AND m.ref_id = v.ref_id THEN 1 ELSE 0 END AS aligned
         FROM search_vec v
         JOIN search_fts_map m ON m.rowid = v.rowid
         WHERE v.kind = 'architecture'
         ORDER BY v.ref_id`,
      ),
    );
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.aligned === 1)).toBe(true);
  });

  test("caps per-file embedding batches without capping FTS symbol indexing", async () => {
    const batchSizes: number[] = [];
    const embedding = runtime(async (texts) => {
      batchSizes.push(texts.length);
      return unitEmbeddings(texts);
    });
    const repository = new BrainRepository(brain, embedding);
    const project = await repository.ensureProject("capped-project");
    const symbols = Array.from({ length: 300 }, (_, index) => ({
      name: `cappedSymbol${index}`,
      kind: "function",
      lineStart: index + 1,
      lineEnd: index + 1,
    }));

    const result = await repository.replaceFileSymbols(
      project.id,
      "src/capped.ts",
      "sha1",
      "typescript",
      symbols,
    );

    expect(result.symbolIds).toHaveLength(300);
    expect(batchSizes).toEqual([256]);
    const vectorCount = await brain.write((db) =>
      all<{ count: number }>(db, "SELECT COUNT(*) AS count FROM search_vec WHERE kind = 'symbol'"),
    );
    expect(vectorCount[0]?.count).toBe(256);
  });

  test("provider failures do not break writes and leave FTS fallback available", async () => {
    const warnings: string[] = [];
    const logger: Logger = {
      debug: () => undefined,
      info: () => undefined,
      warn: (message) => warnings.push(message),
      error: () => undefined,
      child: () => logger,
    };
    const failing = runtime(async () => {
      throw new Error("upstream status 500");
    }, logger);
    const repository = new BrainRepository(brain, failing);
    const project = await repository.ensureProject("fallback-project");

    const decisionId = await repository.addDecision({
      projectId: project.id,
      title: "Fallback decision",
      decision: "provider outage uniquefallbackterm",
      rationale: "writes must survive",
    });
    expect(decisionId).toBeGreaterThan(0);
    expect(warnings).toContain("embedding provider failed; continuing with FTS only");
    const vectorRows = await brain.write((db) => {
      try {
        return all(db, "SELECT rowid FROM search_vec");
      } catch (error) {
        if (error instanceof Error && error.message.includes("no such table")) {
          return [];
        }
        throw error;
      }
    });
    expect(vectorRows).toHaveLength(0);

    const context = await getProjectContext(
      brain,
      { project: "fallback-project", query: "uniquefallbackterm" },
      failing,
    );
    expect(context.search_results.length).toBeGreaterThan(0);
    expect(context.search_results[0]).toHaveProperty("bm25Score");
  });

  test("circuit breaker skips repeated provider failures during cooldown", async () => {
    const warnings: string[] = [];
    const logger: Logger = {
      debug: () => undefined,
      info: () => undefined,
      warn: (message) => warnings.push(message),
      error: () => undefined,
      child: () => logger,
    };
    let calls = 0;
    let shouldFail = true;
    const embedding = runtime(async (texts) => {
      calls += 1;
      if (shouldFail) {
        throw new Error("provider unavailable");
      }
      return unitEmbeddings(texts);
    }, logger);
    embedding.failureCooldownMs = 60_000;
    const repository = new BrainRepository(brain, embedding);
    const project = await repository.ensureProject("circuit-project");
    const input = {
      projectId: project.id,
      title: "Circuit fallback",
      decision: "circuit breaker fallback",
      rationale: "avoid repeated timeouts",
    };

    await repository.addDecision(input);
    expect(calls).toBe(1);
    expect(warnings).toHaveLength(1);
    expect(embedding.circuitOpenUntil ?? 0).toBeGreaterThan(Date.now());

    await repository.addDecision(input);
    expect(calls).toBe(1);
    expect(warnings).toHaveLength(1);

    shouldFail = false;
    embedding.circuitOpenUntil = 0;
    await repository.addDecision(input);
    expect(calls).toBe(2);
    const vectorRows = await brain.write((db) =>
      all<{ count: number }>(
        db,
        "SELECT COUNT(*) AS count FROM search_vec WHERE kind = 'decision'",
      ),
    );
    expect(vectorRows[0]?.count).toBe(1);
  });

  test("does not call the embedding provider when the project does not exist", async () => {
    let calls = 0;
    const embedding = runtime(async (texts) => {
      calls += 1;
      return unitEmbeddings(texts);
    });

    await expect(
      getProjectContext(brain, { project: "missing-project", query: "semantic" }, embedding),
    ).rejects.toThrow("project not found");
    expect(calls).toBe(0);
  });

  test("get_project_context returns vector-only semantic hits when embeddings are available", async () => {
    const embedding = runtime(unitEmbeddings);
    const repository = new BrainRepository(brain, embedding);
    const project = await repository.ensureProject("semantic-project");
    await repository.replaceFileSymbols(project.id, "src/semantic.ts", "sha1", "typescript", [
      { name: "semanticTarget", kind: "function", lineStart: 1, lineEnd: 5 },
    ]);

    const context = await getProjectContext(
      brain,
      { project: "semantic-project", query: "querywithoutftsmatch" },
      embedding,
    );
    expect(context.search_results.length).toBeGreaterThan(0);
    expect(context.search_results[0]).toMatchObject({
      kind: "symbol",
      title: "function semanticTarget",
      vectorScore: 1,
      ftsScore: null,
    });
  });
});

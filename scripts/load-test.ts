import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrainDatabase } from "../src/db/client";
import { hybridSearchIndex } from "../src/db/hybrid";
import { applyMigrations } from "../src/db/migrations";
import { searchIndex } from "../src/db/search";
import { ensureVectorIndex, searchVectorIndex } from "../src/db/vec";
import { getProjectContext } from "../src/domain/context";
import type { EmbeddingRuntime } from "../src/domain/embeddings";

export interface LoadTestOptions {
  files?: number | undefined;
  symbolsPerFile?: number | undefined;
  iterations?: number | undefined;
  keepDatabase?: boolean | undefined;
  embeddings?: boolean | undefined;
  vectorDimensions?: number | undefined;
}

export async function runLoadTest(options: LoadTestOptions = {}) {
  const fileCount = options.files ?? 50_000;
  const symbolsPerFile = options.symbolsPerFile ?? 2;
  const iterations = options.iterations ?? 100;
  const includeEmbeddings = options.embeddings ?? false;
  const vectorDimensions = Math.max(1, Math.trunc(options.vectorDimensions ?? 256));
  const tempDir = mkdtempSync(join(tmpdir(), "brain-load-test-"));
  const dbPath = join(tempDir, "brain.db");
  const brain = new BrainDatabase({ path: dbPath, readConnections: 2 });

  try {
    await brain.migrate(applyMigrations);
    if (includeEmbeddings) {
      await brain.write((db) =>
        ensureVectorIndex(db, { enabled: true, dimensions: vectorDimensions }),
      );
    }

    const seedStartedAt = performance.now();
    await brain.writeTransaction((db) => {
      db.query("INSERT INTO projects(slug, repo_full_name) VALUES (?, ?)").run(
        "load-project",
        "Personed/load-project",
      );
      const insertFile = db.query(
        "INSERT INTO files(project_id, path, last_sha, language, removed) VALUES (1, ?, ?, ?, 0)",
      );
      const insertSymbol = db.query(
        "INSERT INTO symbols(file_id, name, kind, line_start, line_end, last_sha) VALUES (?, ?, ?, ?, ?, ?)",
      );
      const insertFts = db.query(
        "INSERT INTO search_fts(rowid, kind, ref_id, title, body) VALUES (?, ?, ?, ?, ?)",
      );
      const insertFtsMap = db.query(
        "INSERT INTO search_fts_map(kind, ref_id, rowid, project_id, title, body) VALUES (?, ?, ?, ?, ?, ?)",
      );
      const insertVector = includeEmbeddings
        ? db.query(
            "INSERT INTO search_vec(rowid, embedding, kind, ref_id, project_id) VALUES (?, ?, ?, ?, ?)",
          )
        : null;

      for (let fileIndex = 0; fileIndex < fileCount; fileIndex += 1) {
        const path = `src/file${fileIndex}.ts`;
        const fileId = Number(insertFile.run(path, "load-sha", "typescript").lastInsertRowid);
        for (let symbolIndex = 0; symbolIndex < symbolsPerFile; symbolIndex += 1) {
          const name = `symbol${fileIndex}_${symbolIndex}`;
          const symbolId = Number(
            insertSymbol.run(fileId, name, "function", 1, 10, "load-sha").lastInsertRowid,
          );
          const title = `function ${name}`;
          const body = `${path}\n${name}\nfunction`;
          insertFts.run(symbolId, "symbol", String(symbolId), title, body);
          insertFtsMap.run("symbol", String(symbolId), symbolId, 1, title, body);
          insertVector?.run(
            symbolId,
            embeddingForSymbol(symbolId, vectorDimensions),
            "symbol",
            String(symbolId),
            1,
          );
        }
      }
    });
    const seedMs = performance.now() - seedStartedAt;

    const targetFileIndex = fileCount - 1;
    const targetSymbolIndex = 0;
    const targetSymbolId = targetFileIndex * symbolsPerFile + targetSymbolIndex + 1;
    const targetQuery = `symbol${targetFileIndex}_${targetSymbolIndex}`;
    const queryEmbedding = embeddingForSymbol(targetSymbolId, vectorDimensions);
    const embeddingRuntime: EmbeddingRuntime | undefined = includeEmbeddings
      ? {
          dimensions: vectorDimensions,
          provider: {
            model: "load-test-deterministic",
            dimensions: vectorDimensions,
            embed: async (texts) =>
              texts.map((text) =>
                Array.from(embeddingForText(text, vectorDimensions, symbolsPerFile)),
              ),
          },
        }
      : undefined;
    const vectorOptions = {
      enabled: true,
      dimensions: vectorDimensions,
      projectId: 1,
      kind: "symbol",
      limit: 10,
    };

    collectGarbage();
    const contextCold = await measureOperation(iterations, () =>
      getProjectContext(brain, {
        project: "load-project",
        maxTokens: 2000,
      }),
    );
    const contextFts = await measureOperation(iterations, () =>
      getProjectContext(brain, {
        project: "load-project",
        query: targetQuery,
        maxTokens: 2000,
      }),
    );
    const contextBroadFts = await measureOperation(iterations, () =>
      getProjectContext(brain, {
        project: "load-project",
        query: "function",
        maxTokens: 2000,
      }),
    );
    const ftsBroadDirect = await measureOperation(iterations, async () =>
      brain.read((db) => searchIndex(db, "function", { projectId: 1, limit: 10 })),
    );
    const embeddingBenchmarks = includeEmbeddings
      ? {
          vector_dimensions: vectorDimensions,
          fts_direct: await measureOperation(iterations, () =>
            brain.read((db) =>
              searchIndex(db, targetQuery, { projectId: 1, kind: "symbol", limit: 10 }),
            ),
          ),
          vector_direct: await measureOperation(iterations, () =>
            brain.read((db) => searchVectorIndex(db, queryEmbedding, vectorOptions)),
          ),
          hybrid_direct: await measureOperation(iterations, () =>
            brain.read((db) => hybridSearchIndex(db, targetQuery, queryEmbedding, vectorOptions)),
          ),
          context_with_hybrid_query: await measureOperation(iterations, () =>
            getProjectContext(
              brain,
              {
                project: "load-project",
                query: targetQuery,
                maxTokens: 2000,
              },
              embeddingRuntime,
            ),
          ),
          context_with_broad_hybrid_query: await measureOperation(iterations, () =>
            getProjectContext(
              brain,
              {
                project: "load-project",
                query: "function",
                maxTokens: 2000,
              },
              embeddingRuntime,
            ),
          ),
        }
      : {};
    const memory = process.memoryUsage();
    const databaseBytes = statSync(dbPath).size;

    return {
      files: fileCount,
      symbols: fileCount * symbolsPerFile,
      iterations,
      embeddings: includeEmbeddings,
      seed_ms: round(seedMs),
      database_mb: round(databaseBytes / 1024 / 1024),
      rss_mb: round(memory.rss / 1024 / 1024),
      heap_used_mb: round(memory.heapUsed / 1024 / 1024),
      context_without_query: contextCold,
      context_with_fts_query: contextFts,
      context_with_broad_fts_query: contextBroadFts,
      fts_broad_direct: ftsBroadDirect,
      ...embeddingBenchmarks,
    };
  } finally {
    await brain.close();
    if (!options.keepDatabase) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

async function measureOperation<T>(iterations: number, operation: () => T | Promise<T>) {
  const samples: number[] = [];
  for (let index = 0; index < iterations; index += 1) {
    const started = performance.now();
    await operation();
    samples.push(performance.now() - started);
  }
  samples.sort((a, b) => a - b);
  const sum = samples.reduce((total, sample) => total + sample, 0);
  return {
    avg_ms: round(sum / samples.length),
    p95_ms: round(samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))] ?? 0),
    max_ms: round(samples[samples.length - 1] ?? 0),
  };
}

function embeddingForText(text: string, dimensions: number, symbolsPerFile: number) {
  const match = /symbol(\d+)_(\d+)/.exec(text);
  if (!match) {
    return embeddingForSymbol(0, dimensions);
  }
  const fileIndex = Number(match[1]);
  const symbolIndex = Number(match[2]);
  return embeddingForSymbol(fileIndex * symbolsPerFile + symbolIndex + 1, dimensions);
}

function embeddingForSymbol(symbolId: number, dimensions: number) {
  const vector = new Float32Array(dimensions);
  const scale = 1 / Math.sqrt(dimensions);
  for (let index = 0; index < dimensions; index += 1) {
    vector[index] = (Math.floor(symbolId / 2 ** index) % 2 === 1 ? 1 : -1) * scale;
  }
  return vector;
}

function collectGarbage() {
  const runtime = Bun as unknown as { gc?: (full?: boolean) => void };
  runtime.gc?.(true);
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}

if (import.meta.main) {
  const result = await runLoadTest({
    files: Number(process.env.LOAD_FILES ?? 50_000),
    symbolsPerFile: Number(process.env.LOAD_SYMBOLS_PER_FILE ?? 2),
    iterations: Number(process.env.LOAD_ITERATIONS ?? 100),
    keepDatabase: process.env.LOAD_KEEP_DATABASE === "true",
    embeddings: process.env.LOAD_EMBEDDINGS === "true",
    vectorDimensions: Number(process.env.LOAD_VECTOR_DIMENSIONS ?? 256),
  });
  console.log(JSON.stringify(result, null, 2));
}

import { loadConfig } from "../config";
import { BrainDatabase, all, run } from "../db/client";
import { applyMigrations } from "../db/migrations";
import { BrainRepository } from "../db/repository";
import { ensureVectorIndex } from "../db/vec";
import { createEmbeddingRuntime, vectorOptions } from "../domain/embeddings";
import { type Logger, createLogger } from "../obs/log";
import { isGeneratedPath } from "./diff";
import { FileTooLargeError, GitHubClient } from "./github";
import { extractSymbols, languageForPath } from "./symbols";

export interface ReindexOptions {
  brain: BrainDatabase;
  github: GitHubClient;
  repo: string;
  ref: string;
  repository?: BrainRepository | undefined;
  maxFileBytes?: number | undefined;
  generatedPathPatterns?: RegExp[] | undefined;
  concurrency?: number | undefined;
  logger?: Logger | undefined;
}

export interface ReindexStats {
  repo: string;
  ref: string;
  listedFiles: number;
  indexedFiles: number;
  indexedSymbols: number;
  tombstonedFiles: number;
  skippedFiles: number;
}

export async function reindexRepository(options: ReindexOptions): Promise<ReindexStats> {
  const repository = options.repository ?? new BrainRepository(options.brain);
  const maxFileBytes = options.maxFileBytes ?? 512 * 1024;
  const project = await repository.ensureProject(options.repo, options.repo);
  const entries = await options.github.listFiles(options.repo, options.ref);
  const seen = new Set<string>();
  const stats: ReindexStats = {
    repo: options.repo,
    ref: options.ref,
    listedFiles: entries.length,
    indexedFiles: 0,
    indexedSymbols: 0,
    tombstonedFiles: 0,
    skippedFiles: 0,
  };

  let cursor = 0;
  const workerCount = Math.max(1, Math.trunc(options.concurrency ?? 4));
  async function worker() {
    while (cursor < entries.length) {
      const entry = entries[cursor];
      cursor += 1;
      const path = entry?.path;
      if (!path) {
        continue;
      }
      if (
        isGeneratedPath(path, options.generatedPathPatterns) ||
        (entry?.size !== undefined && entry.size > maxFileBytes)
      ) {
        stats.skippedFiles += 1;
        continue;
      }

      let content: string;
      try {
        content = await options.github.getFileText(options.repo, path, options.ref, maxFileBytes);
      } catch (error) {
        if (error instanceof FileTooLargeError) {
          stats.skippedFiles += 1;
          continue;
        }
        throw error;
      }
      if (content.includes("\0")) {
        stats.skippedFiles += 1;
        continue;
      }

      const symbols = extractSymbols(path, content);
      const result = await repository.replaceFileSymbols(
        project.id,
        path,
        options.ref,
        languageForPath(path) ?? "unknown",
        symbols,
        false,
      );
      seen.add(path);
      stats.indexedFiles += 1;
      stats.indexedSymbols += result.symbolIds.length;
      if (stats.indexedFiles % 500 === 0) {
        options.logger?.info("github reindex progress", {
          repo: options.repo,
          indexedFiles: stats.indexedFiles,
          listedFiles: stats.listedFiles,
        });
      }
    }
  }
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const activeFiles = options.brain.read((db) =>
    all<{ path: string }>(db, "SELECT path FROM files WHERE project_id = ? AND removed = 0", [
      project.id,
    ]),
  );
  for (const file of activeFiles) {
    if (seen.has(file.path)) {
      continue;
    }
    await repository.replaceFileSymbols(
      project.id,
      file.path,
      options.ref,
      languageForPath(file.path) ?? "unknown",
      [],
      true,
    );
    stats.tombstonedFiles += 1;
  }

  await options.brain.writeTransaction((db) => {
    run(db, "INSERT OR IGNORE INTO commits_index(project_id, sha) VALUES (?, ?)", [
      project.id,
      options.ref,
    ]);
  });
  return stats;
}

if (import.meta.main) {
  const [repo, ref] = process.argv.slice(2);
  if (!repo || !ref) {
    console.error("Usage: bun run src/sync/reindex.ts <owner/repo> <commit-sha>");
    process.exit(1);
  }

  const config = loadConfig();
  const logger = createLogger({ level: config.logLevel });
  const brain = new BrainDatabase({ path: config.dbPath });
  try {
    await brain.migrate(applyMigrations);
    const embedding = createEmbeddingRuntime({
      enabled: config.enableEmbeddings,
      apiKey: config.embeddingApiKey,
      model: config.embeddingModel,
      dimensions: config.embeddingDimensions,
      baseUrl: config.embeddingBaseUrl,
      timeoutMs: config.embeddingTimeoutMs,
      batchSize: config.embeddingBatchSize,
      maxInputChars: config.embeddingMaxInputChars,
      logger: logger.child({ component: "embeddings" }),
    });
    if (embedding) {
      await brain.writeTransaction((db) => ensureVectorIndex(db, vectorOptions(embedding)));
    }
    const stats = await reindexRepository({
      brain,
      github: new GitHubClient({ token: config.githubToken }),
      repo,
      ref,
      repository: new BrainRepository(brain, embedding),
      logger,
    });
    console.log(JSON.stringify(stats, null, 2));
  } finally {
    await brain.close();
  }
}

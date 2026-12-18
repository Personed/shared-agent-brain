import type { Database, SQLQueryBindings } from "bun:sqlite";
import { getLoadablePath } from "sqlite-vec";
import { all, get, run } from "./client";

export interface VectorIndexOptions {
  enabled?: boolean | undefined;
  dimensions?: number | undefined;
  extensionPath?: string | undefined;
}

export interface VectorEntry {
  rowid: number;
  kind: string;
  refId: string;
  projectId: number;
  embedding: number[] | Float32Array;
}

export interface VectorSearchHit {
  rowid: number;
  kind: string;
  refId: string;
  projectId: number;
  distance: number;
}

export interface VectorSearchOptions extends VectorIndexOptions {
  kind?: string | undefined;
  projectId?: number | undefined;
  limit?: number | undefined;
}

const DEFAULT_DIMENSIONS = 256;
const loadedConnections = new WeakSet<Database>();

export function ensureVectorIndex(db: Database, options: VectorIndexOptions = {}) {
  if (!options.enabled) {
    return false;
  }
  const dimensions = normalizeDimensions(options.dimensions);
  loadVecExtension(db, options.extensionPath);

  const existing = get<{ sql: string }>(
    db,
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'search_vec'",
  );
  if (!existing) {
    db.exec(
      `CREATE VIRTUAL TABLE search_vec USING vec0(
        embedding float[${dimensions}] distance_metric=cosine,
        kind TEXT,
        ref_id TEXT,
        project_id INTEGER
      )`,
    );
    return true;
  }

  const match = /float\s*\[\s*(\d+)\s*\]/i.exec(existing.sql);
  if (match?.[1] !== String(dimensions)) {
    throw new Error(
      `search_vec dimensions mismatch: table uses ${match?.[1] ?? "unknown"}, expected ${dimensions}`,
    );
  }
  if (!/distance_metric\s*=\s*cosine/i.test(existing.sql)) {
    throw new Error(
      "search_vec distance metric mismatch: expected distance_metric=cosine; recreate search_vec and rebuild embeddings",
    );
  }
  return true;
}

export function upsertVectorEntry(
  db: Database,
  entry: VectorEntry,
  options: VectorIndexOptions = {},
) {
  if (!ensureVectorIndex(db, options)) {
    return false;
  }
  const dimensions = normalizeDimensions(options.dimensions);
  const embedding = normalizeEmbedding(entry.embedding, dimensions);
  run(db, "DELETE FROM search_vec WHERE kind = ? AND ref_id = ? AND project_id = ?", [
    entry.kind,
    entry.refId,
    entry.projectId,
  ]);
  run(
    db,
    "INSERT INTO search_vec(rowid, embedding, kind, ref_id, project_id) VALUES (?, ?, ?, ?, ?)",
    [entry.rowid, embedding, entry.kind, entry.refId, entry.projectId],
  );
  return true;
}

export function deleteVectorEntry(
  db: Database,
  kind: string,
  refId: string,
  projectId: number,
  options: VectorIndexOptions = {},
) {
  if (!ensureVectorIndex(db, options)) {
    return false;
  }
  const result = run(
    db,
    "DELETE FROM search_vec WHERE kind = ? AND ref_id = ? AND project_id = ?",
    [kind, refId, projectId],
  );
  return Number(result.changes) > 0;
}

export function searchVectorIndex(
  db: Database,
  embedding: number[] | Float32Array,
  options: VectorSearchOptions = {},
): VectorSearchHit[] {
  if (!ensureVectorIndex(db, options)) {
    return [];
  }
  const dimensions = normalizeDimensions(options.dimensions);
  const limit = Math.max(1, Math.trunc(options.limit ?? 10));
  const vector = normalizeEmbedding(embedding, dimensions);
  const filters: string[] = [];
  const filterParams: SQLQueryBindings[] = [];
  if (options.kind) {
    filters.push("AND kind = ?");
    filterParams.push(options.kind);
  }
  if (options.projectId !== undefined) {
    filters.push("AND project_id = ?");
    filterParams.push(options.projectId);
  }

  return all<VectorSearchHit>(
    db,
    `SELECT rowid, kind, ref_id AS "refId", project_id AS "projectId", distance
     FROM search_vec
     WHERE embedding MATCH ? AND k = ? ${filters.join(" ")}
     ORDER BY distance`,
    [vector, limit, ...filterParams],
  );
}

function loadVecExtension(db: Database, extensionPath?: string) {
  if (loadedConnections.has(db)) {
    return;
  }
  db.loadExtension(extensionPath ?? getLoadablePath());
  loadedConnections.add(db);
}

function normalizeDimensions(dimensions = DEFAULT_DIMENSIONS) {
  const normalized = Math.trunc(dimensions);
  if (!Number.isFinite(normalized) || normalized < 1 || normalized > 4096) {
    throw new Error(`invalid embedding dimensions: ${dimensions}`);
  }
  return normalized;
}

function normalizeEmbedding(embedding: number[] | Float32Array, dimensions: number) {
  const vector = embedding instanceof Float32Array ? embedding : new Float32Array(embedding);
  if (vector.length !== dimensions) {
    throw new Error(`embedding length mismatch: got ${vector.length}, expected ${dimensions}`);
  }
  for (const value of vector) {
    if (!Number.isFinite(value)) {
      throw new Error("embedding contains a non-finite value");
    }
  }
  return vector;
}

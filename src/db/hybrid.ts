import type { Database } from "bun:sqlite";
import { get } from "./client";
import { type SearchEntry, type SearchHit, type SearchOptions, searchIndex } from "./search";
import { type VectorIndexOptions, searchVectorIndex } from "./vec";

export interface HybridSearchOptions extends SearchOptions, VectorIndexOptions {
  textWeight?: number | undefined;
  vectorWeight?: number | undefined;
}

export interface HybridSearchHit extends SearchEntry {
  score: number;
  ftsScore: number | null;
  vectorScore: number | null;
  distance: number | null;
  referenceTime: string | null;
}

type HybridCandidate = {
  entry: SearchEntry;
  ftsScore: number | null;
  vectorScore: number | null;
  distance: number | null;
  referenceTime: string | null;
};

export function hybridSearchIndex(
  db: Database,
  query: string,
  embedding: number[] | Float32Array,
  options: HybridSearchOptions = {},
): HybridSearchHit[] {
  const limit = Math.max(1, Math.trunc(options.limit ?? 10));
  const candidateLimit = Math.max(limit, limit * 3);
  const textWeight = Math.max(0, options.textWeight ?? 0.6);
  const vectorWeight = Math.max(0, options.vectorWeight ?? 0.4);
  if (textWeight + vectorWeight === 0) {
    throw new Error("hybrid search requires a positive text or vector weight");
  }

  const sharedOptions = {
    kind: options.kind,
    projectId: options.projectId,
    limit: candidateLimit,
  };
  const textHits = searchIndex(db, query, {
    ...sharedOptions,
    recencyHalfLifeHours: options.recencyHalfLifeHours,
    bm25Weight: options.bm25Weight,
    recencyWeight: options.recencyWeight,
  });
  const vectorHits = searchVectorIndex(db, embedding, {
    ...sharedOptions,
    enabled: options.enabled,
    dimensions: options.dimensions,
    extensionPath: options.extensionPath,
  });

  const candidates = new Map<string, HybridCandidate>();
  for (const hit of textHits) {
    candidates.set(candidateKey(hit), {
      entry: {
        kind: hit.kind,
        refId: hit.refId,
        projectId: hit.projectId,
        title: hit.title,
        body: hit.body,
      },
      ftsScore: hit.score,
      vectorScore: null,
      distance: null,
      referenceTime: hit.referenceTime,
    });
  }
  for (const hit of vectorHits) {
    const key = candidateKey(hit);
    const existing = candidates.get(key);
    const vectorScore = 1 / (1 + hit.distance);
    if (existing) {
      existing.vectorScore = vectorScore;
      existing.distance = hit.distance;
      continue;
    }
    const mapped = get<{ title: string; body: string }>(
      db,
      "SELECT title, body FROM search_fts_map WHERE rowid = ?",
      [hit.rowid],
    );
    candidates.set(key, {
      entry: {
        kind: hit.kind,
        refId: hit.refId,
        projectId: hit.projectId,
        title: mapped?.title ?? "",
        body: mapped?.body ?? "",
      },
      ftsScore: null,
      vectorScore,
      distance: hit.distance,
      referenceTime: null,
    });
  }

  const weightTotal = textWeight + vectorWeight;
  return [...candidates.values()]
    .map((candidate) => ({
      ...candidate.entry,
      score:
        (textWeight * (candidate.ftsScore ?? 0) + vectorWeight * (candidate.vectorScore ?? 0)) /
        weightTotal,
      ftsScore: candidate.ftsScore,
      vectorScore: candidate.vectorScore,
      distance: candidate.distance,
      referenceTime: candidate.referenceTime,
    }))
    .sort(
      (left, right) =>
        right.score - left.score ||
        (right.ftsScore ?? 0) - (left.ftsScore ?? 0) ||
        (right.vectorScore ?? 0) - (left.vectorScore ?? 0) ||
        left.refId.localeCompare(right.refId),
    )
    .slice(0, limit);
}

function candidateKey(hit: Pick<SearchHit, "kind" | "refId">) {
  return `${hit.kind}\0${hit.refId}`;
}

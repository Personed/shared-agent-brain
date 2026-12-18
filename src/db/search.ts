import type { Database } from "bun:sqlite";
import { all, get, run } from "./client";

export interface SearchEntry {
  kind: string;
  refId: string;
  projectId: number;
  title: string;
  body: string;
}

export interface SearchHit extends SearchEntry {
  score: number;
  bm25Score: number;
  recencyScore: number;
  referenceTime: string | null;
}

export interface SearchOptions {
  kind?: string | undefined;
  projectId?: number | undefined;
  limit?: number | undefined;
  recencyHalfLifeHours?: number | undefined;
  bm25Weight?: number | undefined;
  recencyWeight?: number | undefined;
}

type SearchMapRow = {
  rowid: number;
  kind: string;
  ref_id: string;
  project_id: number | null;
  title: string;
  body: string;
};

export function ensureSearchIndex(db: Database) {
  db.exec(
    "CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(kind, ref_id, title, body, content='')",
  );
  db.exec(`
    CREATE TABLE IF NOT EXISTS search_fts_map (
      kind TEXT NOT NULL,
      ref_id TEXT NOT NULL,
      rowid INTEGER NOT NULL UNIQUE,
      project_id INTEGER,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      PRIMARY KEY (kind, ref_id)
    )
  `);
}

export function upsertSearchEntry(db: Database, entry: SearchEntry) {
  ensureSearchIndex(db);
  const existing = get<SearchMapRow>(
    db,
    "SELECT rowid, kind, ref_id, project_id, title, body FROM search_fts_map WHERE kind = ? AND ref_id = ?",
    [entry.kind, entry.refId],
  );

  if (existing) {
    run(
      db,
      "INSERT INTO search_fts(search_fts, rowid, kind, ref_id, title, body) VALUES('delete', ?, ?, ?, ?, ?)",
      [existing.rowid, existing.kind, existing.ref_id, existing.title, existing.body],
    );
    run(db, "INSERT INTO search_fts(rowid, kind, ref_id, title, body) VALUES (?, ?, ?, ?, ?)", [
      existing.rowid,
      entry.kind,
      entry.refId,
      entry.title,
      entry.body,
    ]);
    run(
      db,
      "UPDATE search_fts_map SET project_id = ?, title = ?, body = ? WHERE kind = ? AND ref_id = ?",
      [entry.projectId, entry.title, entry.body, entry.kind, entry.refId],
    );
    return existing.rowid;
  }

  const inserted = run(
    db,
    "INSERT INTO search_fts(kind, ref_id, title, body) VALUES (?, ?, ?, ?)",
    [entry.kind, entry.refId, entry.title, entry.body],
  );
  const rowid = Number(inserted.lastInsertRowid);
  run(
    db,
    "INSERT INTO search_fts_map(kind, ref_id, rowid, project_id, title, body) VALUES (?, ?, ?, ?, ?, ?)",
    [entry.kind, entry.refId, rowid, entry.projectId, entry.title, entry.body],
  );
  return rowid;
}

export function deleteSearchEntry(db: Database, kind: string, refId: string) {
  ensureSearchIndex(db);
  const existing = get<SearchMapRow>(
    db,
    "SELECT rowid, kind, ref_id, project_id, title, body FROM search_fts_map WHERE kind = ? AND ref_id = ?",
    [kind, refId],
  );
  if (!existing) {
    return false;
  }
  run(
    db,
    "INSERT INTO search_fts(search_fts, rowid, kind, ref_id, title, body) VALUES('delete', ?, ?, ?, ?, ?)",
    [existing.rowid, existing.kind, existing.ref_id, existing.title, existing.body],
  );
  run(db, "DELETE FROM search_fts_map WHERE kind = ? AND ref_id = ?", [kind, refId]);
  return true;
}

type SearchCandidate = SearchEntry & {
  rowid: number;
  bm25Raw: number;
  referenceTime: string | null;
};

export function searchIndex(db: Database, query: string, options: SearchOptions = {}): SearchHit[] {
  const limit = Math.max(1, Math.trunc(options.limit ?? 10));
  const candidateLimit = Math.max(100, limit * 5);
  const recencyHalfLifeHours = Math.max(1, options.recencyHalfLifeHours ?? 24 * 7);
  const bm25Weight = options.bm25Weight ?? 0.75;
  const recencyWeight = options.recencyWeight ?? 0.25;
  const filters: string[] = [];
  const params: (string | number)[] = [query];
  if (options.kind) {
    filters.push("AND map.kind = ?");
    params.push(options.kind);
  }
  if (options.projectId !== undefined) {
    filters.push("AND map.project_id = ?");
    params.push(options.projectId);
  }
  params.push(candidateLimit);

  const candidates = all<SearchCandidate>(
    db,
    `SELECT
       candidates.rowid,
       candidates.kind,
       candidates.ref_id AS "refId",
       candidates.project_id AS "projectId",
       candidates.title,
       candidates.body,
       candidates."bm25Raw",
       CASE candidates.kind
         WHEN 'decision' THEN (
           SELECT created_at FROM decisions
           WHERE id = CAST(candidates.ref_id AS INTEGER) AND project_id = candidates.project_id
         )
         WHEN 'checkpoint' THEN (
           SELECT created_at FROM checkpoints
           WHERE id = CAST(candidates.ref_id AS INTEGER) AND project_id = candidates.project_id
         )
         WHEN 'architecture' THEN (
           SELECT created_at FROM architecture_log
           WHERE id = CAST(candidates.ref_id AS INTEGER) AND project_id = candidates.project_id
         )
         WHEN 'symbol' THEN (
           SELECT commits_index.indexed_at
           FROM symbols
           JOIN files ON files.id = symbols.file_id
           LEFT JOIN commits_index
             ON commits_index.project_id = files.project_id
            AND commits_index.sha = symbols.last_sha
           WHERE symbols.id = CAST(candidates.ref_id AS INTEGER)
         )
       END AS "referenceTime"
     FROM (
       SELECT
         map.rowid,
         map.kind,
         map.ref_id,
         map.project_id,
         map.title,
         map.body,
         search_fts.rank AS "bm25Raw"
       FROM search_fts
       JOIN search_fts_map AS map ON map.rowid = search_fts.rowid
       WHERE search_fts MATCH ? ${filters.join(" ")}
       ORDER BY search_fts.rank ASC
       LIMIT ?
     ) AS candidates
     ORDER BY candidates."bm25Raw" ASC, candidates.rowid DESC`,
    params,
  );

  const rawScores = candidates.map((candidate) => candidate.bm25Raw);
  const minBm25 = Math.min(...rawScores);
  const maxBm25 = Math.max(...rawScores);
  const referenceNowMs = Date.now();

  return candidates
    .map((candidate) => {
      const bm25Score =
        maxBm25 === minBm25 ? 0.5 : (maxBm25 - candidate.bm25Raw) / (maxBm25 - minBm25);
      const referenceMs = candidate.referenceTime
        ? Date.parse(candidate.referenceTime)
        : Number.NaN;
      const ageHours = Number.isFinite(referenceMs)
        ? Math.max(0, (referenceNowMs - referenceMs) / 3_600_000)
        : Number.NaN;
      const recencyScore = Number.isFinite(ageHours)
        ? Math.exp(-ageHours / recencyHalfLifeHours)
        : 0.5;
      return {
        kind: candidate.kind,
        refId: candidate.refId,
        projectId: candidate.projectId,
        title: candidate.title,
        body: candidate.body,
        score: bm25Weight * bm25Score + recencyWeight * recencyScore,
        bm25Score,
        recencyScore,
        referenceTime: candidate.referenceTime,
        rowid: candidate.rowid,
      };
    })
    .sort((left, right) => {
      if (right.score !== left.score) {
        return right.score - left.score;
      }
      const leftTime = left.referenceTime ? Date.parse(left.referenceTime) : 0;
      const rightTime = right.referenceTime ? Date.parse(right.referenceTime) : 0;
      if (rightTime !== leftTime) {
        return rightTime - leftTime;
      }
      return right.rowid - left.rowid;
    })
    .slice(0, limit)
    .map(({ rowid: _rowid, ...hit }) => hit);
}

export function syncSearchEntries(db: Database, kind: string, entries: SearchEntry[]) {
  ensureSearchIndex(db);
  const keep = new Set(entries.map((entry) => entry.refId));
  const existing = all<{ ref_id: string }>(db, "SELECT ref_id FROM search_fts_map WHERE kind = ?", [
    kind,
  ]);
  for (const row of existing) {
    if (!keep.has(row.ref_id)) {
      deleteSearchEntry(db, kind, row.ref_id);
    }
  }
  for (const entry of entries) {
    upsertSearchEntry(db, entry);
  }
}

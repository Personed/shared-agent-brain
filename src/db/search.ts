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

export function searchIndex(db: Database, query: string, options: SearchOptions = {}): SearchHit[] {
  const limit = Math.max(1, Math.trunc(options.limit ?? 10));
  const recencyHalfLifeHours = Math.max(1, options.recencyHalfLifeHours ?? 24 * 7);
  const bm25Weight = options.bm25Weight ?? 0.75;
  const recencyWeight = options.recencyWeight ?? 0.25;
  const now = new Date().toISOString();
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
  params.push(now, recencyHalfLifeHours, bm25Weight, recencyWeight, limit);
  return all<SearchHit>(
    db,
    `WITH hits AS (
       SELECT
         map.rowid,
         map.kind,
         map.ref_id AS "refId",
         map.project_id AS "projectId",
         map.title,
         map.body,
         bm25(search_fts) AS "bm25Score",
         CASE map.kind
           WHEN 'decision' THEN (
             SELECT created_at FROM decisions
             WHERE id = CAST(map.ref_id AS INTEGER) AND project_id = map.project_id
           )
           WHEN 'checkpoint' THEN (
             SELECT created_at FROM checkpoints
             WHERE id = CAST(map.ref_id AS INTEGER) AND project_id = map.project_id
           )
           WHEN 'architecture' THEN (
             SELECT created_at FROM architecture_log
             WHERE id = CAST(map.ref_id AS INTEGER) AND project_id = map.project_id
           )
           WHEN 'symbol' THEN (
             SELECT commits_index.indexed_at
             FROM symbols
             JOIN files ON files.id = symbols.file_id
             LEFT JOIN commits_index
               ON commits_index.project_id = files.project_id
              AND commits_index.sha = symbols.last_sha
             WHERE symbols.id = CAST(map.ref_id AS INTEGER)
           )
         END AS "referenceTime"
       FROM search_fts
       JOIN search_fts_map AS map ON map.rowid = search_fts.rowid
       WHERE search_fts MATCH ? ${filters.join(" ")}
     ), scored AS (
       SELECT
         hits.*,
         CASE
           WHEN MAX("bm25Score") OVER () = MIN("bm25Score") OVER () THEN 0.5
           ELSE (MAX("bm25Score") OVER () - "bm25Score") /
                (MAX("bm25Score") OVER () - MIN("bm25Score") OVER ())
         END AS "bm25Relevance",
         COALESCE(
           exp(-max((julianday(?) - julianday("referenceTime")) * 24.0, 0.0) / ?),
           0.5
         ) AS "recencyScore"
       FROM hits
     )
     SELECT
       kind,
       "refId",
       "projectId",
       title,
       body,
       (? * "bm25Relevance" + ? * "recencyScore") AS score,
       "bm25Score",
       "recencyScore",
       "referenceTime"
     FROM scored
     ORDER BY score DESC, "referenceTime" DESC, rowid DESC
     LIMIT ?`,
    params,
  );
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

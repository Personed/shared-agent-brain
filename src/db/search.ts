import type { Database } from "bun:sqlite";
import { all, get, run } from "./client";

export interface SearchEntry {
  kind: string;
  refId: string;
  title: string;
  body: string;
}

export interface SearchHit extends SearchEntry {
  score: number;
}

type SearchMapRow = {
  rowid: number;
  kind: string;
  ref_id: string;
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
    "SELECT rowid, kind, ref_id, title, body FROM search_fts_map WHERE kind = ? AND ref_id = ?",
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
    run(db, "UPDATE search_fts_map SET title = ?, body = ? WHERE kind = ? AND ref_id = ?", [
      entry.title,
      entry.body,
      entry.kind,
      entry.refId,
    ]);
    return existing.rowid;
  }

  const inserted = run(
    db,
    "INSERT INTO search_fts(kind, ref_id, title, body) VALUES (?, ?, ?, ?)",
    [entry.kind, entry.refId, entry.title, entry.body],
  );
  const rowid = Number(inserted.lastInsertRowid);
  run(db, "INSERT INTO search_fts_map(kind, ref_id, rowid, title, body) VALUES (?, ?, ?, ?, ?)", [
    entry.kind,
    entry.refId,
    rowid,
    entry.title,
    entry.body,
  ]);
  return rowid;
}

export function deleteSearchEntry(db: Database, kind: string, refId: string) {
  ensureSearchIndex(db);
  const existing = get<SearchMapRow>(
    db,
    "SELECT rowid, kind, ref_id, title, body FROM search_fts_map WHERE kind = ? AND ref_id = ?",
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

export function searchIndex(
  db: Database,
  query: string,
  options: { kind?: string; limit?: number } = {},
): SearchHit[] {
  const limit = Math.max(1, Math.trunc(options.limit ?? 10));
  const kindFilter = options.kind ? "AND map.kind = ?" : "";
  const params = options.kind ? [query, options.kind, limit] : [query, limit];
  return all<SearchHit>(
    db,
    `SELECT map.kind, map.ref_id AS refId, map.title, map.body, bm25(search_fts) AS score
     FROM search_fts
     JOIN search_fts_map AS map ON map.rowid = search_fts.rowid
     WHERE search_fts MATCH ? ${kindFilter}
     ORDER BY score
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

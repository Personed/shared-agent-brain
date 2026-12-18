CREATE TABLE search_fts_map (
  kind TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  rowid INTEGER NOT NULL UNIQUE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (kind, ref_id)
);

CREATE INDEX search_fts_map_rowid_idx ON search_fts_map(rowid);

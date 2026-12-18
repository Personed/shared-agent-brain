ALTER TABLE search_fts_map ADD COLUMN project_id INTEGER;

UPDATE search_fts_map
SET project_id = (
  SELECT decisions.project_id FROM decisions WHERE decisions.id = CAST(search_fts_map.ref_id AS INTEGER)
)
WHERE kind = 'decision';

UPDATE search_fts_map
SET project_id = (
  SELECT checkpoints.project_id FROM checkpoints WHERE checkpoints.id = CAST(search_fts_map.ref_id AS INTEGER)
)
WHERE kind = 'checkpoint';

UPDATE search_fts_map
SET project_id = (
  SELECT architecture_log.project_id FROM architecture_log WHERE architecture_log.id = CAST(search_fts_map.ref_id AS INTEGER)
)
WHERE kind = 'architecture';

UPDATE search_fts_map
SET project_id = (
  SELECT files.project_id
  FROM symbols
  JOIN files ON files.id = symbols.file_id
  WHERE symbols.id = CAST(search_fts_map.ref_id AS INTEGER)
)
WHERE kind = 'symbol';

CREATE INDEX search_fts_map_project_idx ON search_fts_map(project_id, kind);

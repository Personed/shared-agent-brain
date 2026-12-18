import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getLoadablePath } from "sqlite-vec";
import { all } from "../../src/db/client";
import {
  deleteVectorEntry,
  ensureVectorIndex,
  searchVectorIndex,
  upsertVectorEntry,
} from "../../src/db/vec";

let db: Database;

beforeEach(() => {
  db = new Database(":memory:");
});

afterEach(() => {
  db.close();
});

describe("sqlite-vec index", () => {
  test("creates, upserts, filters, updates, and deletes vector entries", () => {
    const options = { enabled: true, dimensions: 2 };
    expect(ensureVectorIndex(db, options)).toBe(true);

    expect(
      upsertVectorEntry(
        db,
        {
          rowid: 1,
          kind: "symbol",
          refId: "1",
          projectId: 10,
          embedding: [1, 0],
        },
        options,
      ),
    ).toBe(true);
    upsertVectorEntry(
      db,
      {
        rowid: 2,
        kind: "symbol",
        refId: "2",
        projectId: 10,
        embedding: [0, 1],
      },
      options,
    );
    upsertVectorEntry(
      db,
      {
        rowid: 3,
        kind: "symbol",
        refId: "3",
        projectId: 11,
        embedding: [1, 0],
      },
      options,
    );

    const hits = searchVectorIndex(db, [1, 0], {
      ...options,
      kind: "symbol",
      projectId: 10,
      limit: 3,
    });
    expect(hits).toHaveLength(2);
    expect(hits[0]).toMatchObject({ rowid: 1, refId: "1", projectId: 10, distance: 0 });
    expect(hits[1]?.distance).toBeCloseTo(1);
    expect(hits.every((hit) => hit.projectId === 10)).toBe(true);

    upsertVectorEntry(
      db,
      {
        rowid: 1,
        kind: "symbol",
        refId: "1",
        projectId: 10,
        embedding: [0, 1],
      },
      options,
    );
    upsertVectorEntry(
      db,
      {
        rowid: 4,
        kind: "symbol",
        refId: "1",
        projectId: 11,
        embedding: [1, 0],
      },
      options,
    );
    const rows = all(
      db,
      "SELECT rowid, project_id AS projectId FROM search_vec WHERE kind = 'symbol' AND ref_id = '1' ORDER BY project_id",
    );
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.projectId)).toEqual([10, 11]);

    expect(deleteVectorEntry(db, "symbol", "1", 10, options)).toBe(true);
    expect(deleteVectorEntry(db, "symbol", "missing", 10, options)).toBe(false);
    const remaining = all(
      db,
      "SELECT project_id AS projectId FROM search_vec WHERE kind = 'symbol' AND ref_id = '1'",
    );
    expect(remaining).toEqual([{ projectId: 11 }]);
  });

  test("is inert when disabled and rejects dimension mismatch", () => {
    expect(ensureVectorIndex(db, { enabled: false, dimensions: 2 })).toBe(false);
    expect(
      upsertVectorEntry(
        db,
        {
          rowid: 1,
          kind: "symbol",
          refId: "1",
          projectId: 10,
          embedding: [1, 0],
        },
        { enabled: false, dimensions: 2 },
      ),
    ).toBe(false);
    expect(searchVectorIndex(db, [1, 0], { enabled: false, dimensions: 2 })).toEqual([]);

    ensureVectorIndex(db, { enabled: true, dimensions: 2 });
    expect(() => ensureVectorIndex(db, { enabled: true, dimensions: 3 })).toThrow(
      "dimensions mismatch",
    );
    const schema = db.query("SELECT sql FROM sqlite_master WHERE name = 'search_vec'").get() as {
      sql: string;
    } | null;
    expect(schema?.sql).toContain("distance_metric=cosine");
  });

  test("rejects a legacy vector table without cosine distance metric", () => {
    db.loadExtension(getLoadablePath());
    db.exec(
      "CREATE VIRTUAL TABLE search_vec USING vec0(embedding float[2], kind TEXT, ref_id TEXT, project_id INTEGER)",
    );

    expect(() => ensureVectorIndex(db, { enabled: true, dimensions: 2 })).toThrow(
      "distance metric mismatch",
    );
  });
});

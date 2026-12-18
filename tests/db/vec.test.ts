import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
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
    const rows = all(db, "SELECT rowid FROM search_vec WHERE kind = 'symbol' AND ref_id = '1'");
    expect(rows).toHaveLength(1);

    expect(deleteVectorEntry(db, "symbol", "1", options)).toBe(true);
    expect(deleteVectorEntry(db, "symbol", "missing", options)).toBe(false);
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
  });
});

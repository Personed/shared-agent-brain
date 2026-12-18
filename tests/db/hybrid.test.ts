import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrainDatabase } from "../../src/db/client";
import { hybridSearchIndex } from "../../src/db/hybrid";
import { applyMigrations } from "../../src/db/migrations";
import { upsertSearchEntry } from "../../src/db/search";
import { upsertVectorEntry } from "../../src/db/vec";

let tempDir: string;
let brain: BrainDatabase;

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "brain-hybrid-test-"));
  brain = new BrainDatabase({ path: join(tempDir, "brain.db"), readConnections: 1 });
  await brain.migrate(applyMigrations);
});

afterEach(async () => {
  await brain.close();
  rmSync(tempDir, { recursive: true, force: true });
});

test("hybrid search unions project-scoped FTS and vector evidence", async () => {
  const options = { enabled: true, dimensions: 2, projectId: 10, kind: "symbol", limit: 10 };
  await brain.writeTransaction((db) => {
    const textAndVector = upsertSearchEntry(db, {
      kind: "symbol",
      refId: "text-and-vector",
      projectId: 10,
      title: "function alphaBoth",
      body: "alpha shared body",
    });
    const vectorOnly = upsertSearchEntry(db, {
      kind: "symbol",
      refId: "vector-only",
      projectId: 10,
      title: "function betaVector",
      body: "beta semantic neighbor",
    });
    const textOnly = upsertSearchEntry(db, {
      kind: "symbol",
      refId: "text-only",
      projectId: 10,
      title: "function alphaText",
      body: "alpha shared body",
    });
    const otherProject = upsertSearchEntry(db, {
      kind: "symbol",
      refId: "other-project",
      projectId: 11,
      title: "function alphaOther",
      body: "alpha shared body",
    });

    upsertVectorEntry(
      db,
      {
        rowid: textAndVector,
        kind: "symbol",
        refId: "text-and-vector",
        projectId: 10,
        embedding: [1, 0],
      },
      options,
    );
    upsertVectorEntry(
      db,
      {
        rowid: vectorOnly,
        kind: "symbol",
        refId: "vector-only",
        projectId: 10,
        embedding: [1, 0],
      },
      options,
    );
    upsertVectorEntry(
      db,
      {
        rowid: textOnly,
        kind: "symbol",
        refId: "text-only",
        projectId: 10,
        embedding: [0, 1],
      },
      options,
    );
    upsertVectorEntry(
      db,
      {
        rowid: otherProject,
        kind: "symbol",
        refId: "other-project",
        projectId: 11,
        embedding: [1, 0],
      },
      options,
    );
  });

  const hits = brain.read((db) => hybridSearchIndex(db, "alpha", [1, 0], options));

  expect(hits[0]?.refId).toBe("text-and-vector");
  expect(hits.map((hit) => hit.refId)).toContain("vector-only");
  expect(hits.map((hit) => hit.refId)).not.toContain("other-project");
  expect(hits.every((hit) => hit.projectId === 10)).toBe(true);
  expect(hits[0]?.ftsScore).not.toBeNull();
  expect(hits[0]?.vectorScore).toBe(1);
});

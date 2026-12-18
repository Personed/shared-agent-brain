import { expect, test } from "bun:test";
import { runLoadTest } from "../../scripts/load-test";

test("project context remains fast over a reduced file/symbol load", async () => {
  const result = await runLoadTest({
    files: 250,
    symbolsPerFile: 2,
    iterations: 10,
  });

  expect(result.files).toBe(250);
  expect(result.symbols).toBe(500);
  expect(result.context_without_query.p95_ms).toBeLessThan(150);
  expect(result.context_with_fts_query.p95_ms).toBeLessThan(150);
  expect(result.context_with_broad_fts_query.avg_ms).toBeGreaterThan(0);
  expect(result.fts_broad_direct.avg_ms).toBeGreaterThan(0);
  expect(result.rss_mb).toBeGreaterThan(0);
});

test("load benchmark reports FTS, vector, and hybrid timings with embeddings enabled", async () => {
  const result = await runLoadTest({
    files: 40,
    symbolsPerFile: 2,
    iterations: 2,
    embeddings: true,
    vectorDimensions: 8,
  });

  expect(result.symbols).toBe(80);
  expect(result.vector_dimensions).toBe(8);
  expect(result.fts_direct?.avg_ms).toBeGreaterThan(0);
  expect(result.vector_direct?.avg_ms).toBeGreaterThan(0);
  expect(result.hybrid_direct?.avg_ms).toBeGreaterThan(0);
  expect(result.context_with_hybrid_query?.avg_ms).toBeGreaterThan(0);
  expect(result.context_with_broad_hybrid_query?.avg_ms).toBeGreaterThan(0);
});

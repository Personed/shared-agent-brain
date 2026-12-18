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
  expect(result.rss_mb).toBeGreaterThan(0);
});

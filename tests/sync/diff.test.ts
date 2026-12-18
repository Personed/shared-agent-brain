import { describe, expect, test } from "bun:test";
import { isGeneratedPath, parseFilePatch, parseUnifiedDiff } from "../../src/sync/diff";

describe("unified diff parser", () => {
  test("parses file changes, hunks, renames, and binary markers", () => {
    const diff = `diff --git a/src/a.ts b/src/a.ts
index 111..222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,2 +1,3 @@
 line
-old
+new
+newer
diff --git a/docs/old.md b/docs/new.md
similarity index 90%
rename from docs/old.md
rename to docs/new.md
diff --git a/assets/logo.png b/assets/logo.png
Binary files differ
diff --git a/dist/generated.js b/dist/generated.js
index 111..222 100644
--- a/dist/generated.js
+++ b/dist/generated.js
@@ -1 +1 @@
-old
+new
`;

    const files = parseUnifiedDiff(diff);
    expect(files).toHaveLength(3);
    expect(files[0]).toMatchObject({
      path: "src/a.ts",
      change: "modified",
      additions: 2,
      deletions: 1,
      binary: false,
    });
    expect(files[0]?.hunks[0]).toEqual({ oldStart: 1, oldLines: 2, newStart: 1, newLines: 3 });
    expect(files[1]).toMatchObject({
      path: "docs/new.md",
      previousPath: "docs/old.md",
      change: "renamed",
    });
    expect(files[2]?.binary).toBe(true);
    expect(files.some((file) => file.path === "dist/generated.js")).toBe(false);
  });

  test("parses patch fragments and marks oversized patches truncated", () => {
    const patch = "@@ -1 +1 @@\n-old\n+new\n";
    const parsed = parseFilePatch("src/a.ts", patch, "modified", { maxFileBytes: 10 });
    expect(parsed.hunks).toHaveLength(1);
    expect(parsed.truncated).toBe(true);
  });

  test("identifies generated paths", () => {
    expect(isGeneratedPath("dist/index.js")).toBe(true);
    expect(isGeneratedPath("src/index.ts")).toBe(false);
  });
});

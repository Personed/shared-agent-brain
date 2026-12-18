import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrainDatabase, get } from "../../src/db/client";
import { applyMigrations } from "../../src/db/migrations";
import { BrainRepository } from "../../src/db/repository";
import { GitHubClient } from "../../src/sync/github";
import { reindexRepository } from "../../src/sync/reindex";

async function withBrain<T>(operation: (brain: BrainDatabase) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "brain-reindex-test-"));
  const brain = new BrainDatabase({ path: join(dir, "brain.db"), readConnections: 1 });
  try {
    await brain.migrate(applyMigrations);
    return await operation(brain);
  } finally {
    await brain.close();
    await rm(dir, { recursive: true, force: true });
  }
}

function mockGitHub(contents: Map<string, string>, truncated = false) {
  const calls = { tree: 0, contents: [] as string[] };
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname.includes("/git/trees/")) {
      calls.tree += 1;
      return new Response(
        JSON.stringify({
          truncated,
          tree: [
            { path: "src/index.ts", type: "blob", size: 20 },
            { path: "src/notes.txt", type: "blob", size: 10 },
            { path: "dist/generated.js", type: "blob", size: 10 },
            { path: "src/blob.bin", type: "blob", size: 3 },
            { path: "src/big.ts", type: "blob", size: 200 },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    const match = /\/contents\/(.+)$/.exec(url.pathname);
    if (match) {
      const path = decodeURIComponent(match[1] ?? "");
      calls.contents.push(path);
      const content = contents.get(path);
      if (content === undefined) {
        return new Response(JSON.stringify({ message: "not found" }), { status: 404 });
      }
      return new Response(content, { status: 200 });
    }
    return new Response(JSON.stringify({ message: "unexpected" }), { status: 404 });
  }) as unknown as typeof fetch;
  return { calls, client: new GitHubClient({ apiBaseUrl: "https://github.test", fetchImpl }) };
}

test("reindexes a repository snapshot and tombstones stale files", async () => {
  await withBrain(async (brain) => {
    const repository = new BrainRepository(brain);
    const project = await repository.ensureProject(
      "Personed/shared-agent-brain",
      "Personed/shared-agent-brain",
    );
    await repository.replaceFileSymbols(project.id, "src/stale.ts", "old", "typescript", [
      { name: "stale", kind: "function", lineStart: 1, lineEnd: 1 },
    ]);
    const github = mockGitHub(
      new Map([
        ["src/index.ts", "export function alpha() {\n  return 1;\n}\n"],
        ["src/notes.txt", "plain text\n"],
        ["dist/generated.js", "generated();\n"],
        ["src/blob.bin", "a\0b"],
        ["src/big.ts", "export function tooBig() {}\n"],
      ]),
    );

    const stats = await reindexRepository({
      brain,
      github: github.client,
      repo: "Personed/shared-agent-brain",
      ref: "head-sha",
      maxFileBytes: 100,
    });

    expect(stats).toMatchObject({
      listedFiles: 5,
      indexedFiles: 2,
      indexedSymbols: 1,
      tombstonedFiles: 1,
      skippedFiles: 3,
    });
    expect(github.calls.contents).toEqual(["src/index.ts", "src/notes.txt", "src/blob.bin"]);
    expect(
      brain.read((db) =>
        get<{ removed: number }>(db, "SELECT removed FROM files WHERE path = ?", ["src/stale.ts"]),
      )?.removed,
    ).toBe(1);
    expect(
      brain.read((db) =>
        get<{ sha: string }>(db, "SELECT sha FROM commits_index WHERE project_id = ?", [
          project.id,
        ]),
      )?.sha,
    ).toBe("head-sha");
  });
});

test("refuses truncated git tree responses for safe reindexing", async () => {
  await withBrain(async (brain) => {
    const github = mockGitHub(new Map(), true);
    await expect(
      reindexRepository({
        brain,
        github: github.client,
        repo: "Personed/shared-agent-brain",
        ref: "head-sha",
      }),
    ).rejects.toThrow("truncated");
  });
});

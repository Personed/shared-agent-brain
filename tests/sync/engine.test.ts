import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrainDatabase, all, get } from "../../src/db/client";
import { applyMigrations } from "../../src/db/migrations";
import { GitHubSyncEngine } from "../../src/sync/engine";
import { GitHubClient } from "../../src/sync/github";
import { replayWebhookPayload } from "../../src/sync/replay";

const payload = JSON.stringify({
  ref: "refs/heads/main",
  before: "before-sha",
  after: "after-sha",
  repository: {
    full_name: "Personed/shared-agent-brain",
    default_branch: "main",
  },
});

function compareBody() {
  return {
    files: [
      {
        filename: "src/index.ts",
        status: "modified",
        patch: "@@ -1 +1 @@\n-old\n+new\n",
      },
      {
        filename: "src/new.ts",
        status: "renamed",
        previous_filename: "src/old.ts",
        patch: "@@ -0,0 +1 @@\n+class\n",
      },
      {
        filename: "docs/ARCHITECTURE.md",
        status: "modified",
        patch: "@@ -1 +1 @@\n-old\n+new\n",
      },
      {
        filename: "src/removed.ts",
        status: "removed",
        patch: "@@ -1 +0,0 @@\n-old\n",
      },
      {
        filename: "dist/generated.js",
        status: "modified",
        patch: "@@ -1 +1 @@\n-old\n+new\n",
      },
    ],
  };
}

function contents(): Map<string, string> {
  return new Map([
    ["src/index.ts", "export function alpha() {\n  return 1;\n}\n"],
    ["src/new.ts", "export class Beta {\n}\n"],
    ["docs/ARCHITECTURE.md", "# Architecture\n"],
    ["dist/generated.js", "throw new Error('should not fetch generated files')\n"],
  ]);
}

function mockGitHub(options: { failCompareTimes?: number } = {}) {
  const calls = { compare: 0, contents: [] as string[] };
  let failures = options.failCompareTimes ?? 0;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname.includes("/compare/")) {
      calls.compare += 1;
      if (failures > 0) {
        failures -= 1;
        return new Response(JSON.stringify({ message: "boom" }), { status: 500 });
      }
      return new Response(JSON.stringify(compareBody()), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    const match = /\/contents\/(.+)$/.exec(url.pathname);
    if (match) {
      const path = decodeURIComponent(match[1] ?? "");
      calls.contents.push(path);
      const content = contents().get(path);
      if (content === undefined) {
        return new Response(JSON.stringify({ message: "not found" }), { status: 404 });
      }
      return new Response(content, { status: 200 });
    }
    return new Response(JSON.stringify({ message: "unexpected" }), { status: 404 });
  }) as unknown as typeof fetch;

  return {
    calls,
    client: new GitHubClient({ apiBaseUrl: "https://github.test", fetchImpl }),
  };
}

async function withBrain<T>(operation: (brain: BrainDatabase) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "brain-sync-test-"));
  const brain = new BrainDatabase({ path: join(dir, "brain.db"), readConnections: 1 });
  try {
    await brain.migrate(applyMigrations);
    return await operation(brain);
  } finally {
    await brain.close();
    await rm(dir, { recursive: true, force: true });
  }
}

describe("GitHubSyncEngine", () => {
  test("processes push webhooks into files, symbols, architecture log, commit and delivery state", async () => {
    await withBrain(async (brain) => {
      const github = mockGitHub();
      const engine = new GitHubSyncEngine({
        brain,
        github: github.client,
        repoAllowlist: ["Personed/shared-agent-brain"],
        sleep: async () => undefined,
      });

      const outcome = await engine.receive({
        deliveryId: "delivery-1",
        eventType: "push",
        rawBody: payload,
      });
      expect(outcome.status).toBe(202);
      await engine.drain();

      expect(github.calls.compare).toBe(1);
      expect(github.calls.contents).not.toContain("dist/generated.js");

      const files = brain.read((db) =>
        all<{ path: string; removed: number }>(db, "SELECT path, removed FROM files ORDER BY path"),
      );
      expect(files).toEqual([
        { path: "docs/ARCHITECTURE.md", removed: 0 },
        { path: "src/index.ts", removed: 0 },
        { path: "src/new.ts", removed: 0 },
        { path: "src/old.ts", removed: 1 },
        { path: "src/removed.ts", removed: 1 },
      ]);

      const symbols = brain.read((db) =>
        all<{ name: string }>(db, "SELECT name FROM symbols ORDER BY name"),
      );
      expect(symbols.map((row) => row.name)).toEqual(["Beta", "alpha"]);

      const arch = brain.read((db) =>
        get<{ path: string; sha: string }>(
          db,
          "SELECT path, sha FROM architecture_log WHERE path = ?",
          ["docs/ARCHITECTURE.md"],
        ),
      );
      expect(arch).toMatchObject({ path: "docs/ARCHITECTURE.md", sha: "after-sha" });

      expect(
        brain.read((db) =>
          get(db, "SELECT status FROM sync_deliveries WHERE delivery_id = 'delivery-1'"),
        ),
      ).toEqual({ status: "done" });
      expect(
        brain.read((db) => get(db, "SELECT sha FROM commits_index WHERE sha = 'after-sha'")),
      ).toEqual({
        sha: "after-sha",
      });
    });
  });

  test("deduplicates redelivered webhook ids", async () => {
    await withBrain(async (brain) => {
      const github = mockGitHub();
      const engine = new GitHubSyncEngine({
        brain,
        github: github.client,
        repoAllowlist: ["Personed/shared-agent-brain"],
        sleep: async () => undefined,
      });

      expect(
        (await engine.receive({ deliveryId: "delivery-1", eventType: "push", rawBody: payload }))
          .status,
      ).toBe(202);
      await engine.drain();
      const duplicate = await engine.receive({
        deliveryId: "delivery-1",
        eventType: "push",
        rawBody: payload,
      });

      expect(duplicate).toEqual({ status: 200, body: { status: "duplicate" } });
      expect(github.calls.compare).toBe(1);
    });
  });

  test("ignores non-default branches and non-allowlisted repos without fetching", async () => {
    await withBrain(async (brain) => {
      const github = mockGitHub();
      const engine = new GitHubSyncEngine({
        brain,
        github: github.client,
        repoAllowlist: ["Personed/shared-agent-brain"],
      });

      const feature = payload.replace("refs/heads/main", "refs/heads/feature");
      expect(
        (await engine.receive({ deliveryId: "d-branch", eventType: "push", rawBody: feature }))
          .body,
      ).toEqual({
        status: "ignored",
        reason: "branch",
      });

      const otherRepo = payload.replace("Personed/shared-agent-brain", "Personed/other");
      expect(
        (await engine.receive({ deliveryId: "d-repo", eventType: "push", rawBody: otherRepo }))
          .body,
      ).toEqual({
        status: "ignored",
        reason: "repo_allowlist",
      });
      expect(github.calls.compare).toBe(0);

      const closedEngine = new GitHubSyncEngine({ brain, github: github.client });
      expect(
        (
          await closedEngine.receive({
            deliveryId: "d-empty-allowlist",
            eventType: "push",
            rawBody: payload,
          })
        ).body,
      ).toEqual({
        status: "ignored",
        reason: "repo_allowlist",
      });
      expect(github.calls.compare).toBe(0);
    });
  });

  test("retries transient failures and marks exhausted deliveries failed", async () => {
    await withBrain(async (brain) => {
      const github = mockGitHub({ failCompareTimes: 10 });
      const engine = new GitHubSyncEngine({
        brain,
        github: github.client,
        repoAllowlist: ["Personed/shared-agent-brain"],
        retryDelaysMs: [1, 1, 1],
        sleep: async () => undefined,
      });

      expect(
        (await engine.receive({ deliveryId: "delivery-fail", eventType: "push", rawBody: payload }))
          .status,
      ).toBe(202);
      await engine.drain();

      expect(github.calls.compare).toBe(3);
      expect(
        brain.read((db) =>
          get(db, "SELECT status FROM sync_deliveries WHERE delivery_id = 'delivery-fail'"),
        ),
      ).toEqual({ status: "failed" });
    });
  });

  test("replays recorded webhook payload fixtures", async () => {
    await withBrain(async (brain) => {
      const github = mockGitHub();
      const engine = new GitHubSyncEngine({
        brain,
        github: github.client,
        repoAllowlist: ["Personed/shared-agent-brain"],
        sleep: async () => undefined,
      });

      const outcome = await replayWebhookPayload({
        engine,
        payloadFile: join(process.cwd(), "tests/fixtures/github-push.json"),
        deliveryId: "replay-delivery",
      });

      expect(outcome.status).toBe(202);
      expect(github.calls.compare).toBe(1);
      expect(
        brain.read((db) =>
          get(db, "SELECT status FROM sync_deliveries WHERE delivery_id = 'replay-delivery'"),
        ),
      ).toEqual({ status: "done" });
    });
  });
});

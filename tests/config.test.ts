import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";

describe("loadConfig", () => {
  test("applies safe defaults", () => {
    const config = loadConfig({});

    expect(config.dbPath).toBe("./brain.db");
    expect(config.backupDir).toBe("backups");
    expect(config.logLevel).toBe("info");
    expect(config.port).toBe(3000);
    expect(config.enableEmbeddings).toBe(false);
    expect(config.agentTokenHashes).toEqual([]);
    expect(config.repoAllowlist).toEqual([]);
  });

  test("parses comma-separated lists and boolean flags", () => {
    const config = loadConfig({
      DB_PATH: "/data/brain.db",
      PORT: "8080",
      ENABLE_EMBEDDINGS: "true",
      EMBEDDING_API_KEY: "test-embedding-key",
      AGENT_TOKEN_HASHES: "abc, def,,ghi",
      REPO_ALLOWLIST: "Personed/shared-agent-brain, Personed/TALOS",
    });

    expect(config.dbPath).toBe("/data/brain.db");
    expect(config.port).toBe(8080);
    expect(config.enableEmbeddings).toBe(true);
    expect(config.embeddingApiKey).toBe("test-embedding-key");
    expect(config.embeddingModel).toBe("text-embedding-3-small");
    expect(config.embeddingDimensions).toBe(1536);
    expect(config.agentTokenHashes).toEqual(["abc", "def", "ghi"]);
    expect(config.repoAllowlist).toEqual(["Personed/shared-agent-brain", "Personed/TALOS"]);
  });

  test("rejects invalid values with actionable errors", () => {
    expect(() => loadConfig({ PORT: "not-a-number" })).toThrow("Invalid environment configuration");
    expect(() => loadConfig({ ENABLE_EMBEDDINGS: "yes" })).toThrow(
      "Invalid environment configuration",
    );
    expect(() => loadConfig({ ENABLE_EMBEDDINGS: "true" })).toThrow(
      "EMBEDDING_API_KEY is required",
    );
  });
});

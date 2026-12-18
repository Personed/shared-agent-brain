import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("stdio shim speaks MCP initialize over newline-delimited JSON-RPC", () => {
  const tempDir = mkdtempSync(join(tmpdir(), "brain-stdio-test-"));
  try {
    const initialize = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "stdio-test", version: "0.1.0" },
      },
    };
    const result = spawnSync("bun", ["run", "src/server/stdio.ts"], {
      cwd: process.cwd(),
      input: `${JSON.stringify(initialize)}\n`,
      env: { ...process.env, DB_PATH: join(tempDir, "brain.db") },
      encoding: "utf8",
      timeout: 5000,
    });

    expect(result.status).toBe(0);
    expect(result.stderr).toContain("stdio server started");
    const response = JSON.parse(result.stdout.trim()) as {
      result?: { serverInfo?: { name?: string } };
    };
    expect(response.result?.serverInfo?.name).toBe("shared-agent-brain");
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

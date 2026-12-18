import { describe, expect, test } from "bun:test";
import { createLogger, newRequestId } from "../src/obs/log";

describe("structured logger", () => {
  test("emits JSON lines with context and request ids", () => {
    const lines: string[] = [];
    const originalLog = console.log;
    console.log = (message?: unknown) => {
      lines.push(String(message));
    };

    try {
      const requestId = newRequestId();
      createLogger({ level: "debug" }).info("test message", {
        requestId,
        tool: "remember_decision",
      });

      expect(lines).toHaveLength(1);
      const entry = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
      expect(entry.level).toBe("info");
      expect(entry.message).toBe("test message");
      expect(entry.requestId).toBe(requestId);
      expect(entry.tool).toBe("remember_decision");
      expect(typeof entry.timestamp).toBe("string");
    } finally {
      console.log = originalLog;
    }
  });

  test("redacts token-like fields", () => {
    const lines: string[] = [];
    const originalLog = console.log;
    console.log = (message?: unknown) => {
      lines.push(String(message));
    };

    try {
      createLogger().info("secret check", {
        githubToken: "must-not-appear",
        webhookSecret: "must-not-appear",
      });

      const output = lines.join("\n");
      expect(output).not.toContain("must-not-appear");
      expect(output).toContain("[redacted]");
    } finally {
      console.log = originalLog;
    }
  });
});

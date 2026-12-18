import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { generateAgentToken, isTokenAuthorized, sha256Hex } from "../../src/server/auth";

test("agent tokens are random values authenticated only by SHA-256 hash", () => {
  const first = generateAgentToken();
  const second = generateAgentToken();

  expect(first.token).not.toBe(second.token);
  expect(first.hash).toBe(sha256Hex(first.token));
  expect(isTokenAuthorized(first.token, [first.hash])).toBe(true);
  expect(isTokenAuthorized(second.token, [first.hash])).toBe(false);
  expect(isTokenAuthorized(first.token, [])).toBe(false);
});

test("token CLI can hash a presented token", () => {
  const result = spawnSync("bun", ["run", "src/server/token-cli.ts", "hash", "abc"], {
    cwd: process.cwd(),
    encoding: "utf8",
  });

  expect(result.status).toBe(0);
  expect(result.stdout.trim()).toBe(sha256Hex("abc"));
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrainDatabase } from "../../src/db/client";
import { applyMigrations } from "../../src/db/migrations";
import { createHttpHandler } from "../../src/server/http";
import { createGitHubWebhookHandler } from "../../src/sync/webhook";

let tempDir: string;
let brain: BrainDatabase;

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "brain-http-test-"));
  brain = new BrainDatabase({ path: join(tempDir, "brain.db"), readConnections: 1 });
  await brain.migrate(applyMigrations);
});

afterEach(async () => {
  await brain.close();
  rmSync(tempDir, { recursive: true, force: true });
});

test("mounts the GitHub webhook route before MCP bearer auth", async () => {
  const secret = "webhook-secret";
  const rawBody = JSON.stringify({ ref: "refs/heads/main" });
  const signature = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
  let received = false;
  const webhookHandler = createGitHubWebhookHandler(
    {
      async receive() {
        received = true;
        return { status: 202, body: { status: "queued" } };
      },
    },
    secret,
  );
  const handler = createHttpHandler({
    brain,
    tokenHashes: [],
    additionalRoutes: [{ method: "POST", path: "/webhooks/github", handler: webhookHandler }],
  });

  const response = await handler(
    new Request("http://localhost/webhooks/github", {
      method: "POST",
      headers: {
        "x-hub-signature-256": signature,
        "x-github-delivery": "delivery-1",
        "x-github-event": "push",
      },
      body: rawBody,
    }),
  );

  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ status: "queued" });
  expect(received).toBe(true);
});

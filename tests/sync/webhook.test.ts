import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { createGitHubWebhookHandler, verifyGitHubSignature } from "../../src/sync/webhook";

describe("GitHub webhook verification", () => {
  test("accepts valid HMAC signatures and rejects invalid ones", () => {
    const body = JSON.stringify({ hello: "world" });
    const signature = `sha256=${createHmac("sha256", "secret").update(body).digest("hex")}`;

    expect(verifyGitHubSignature("secret", body, signature)).toBe(true);
    expect(verifyGitHubSignature("wrong", body, signature)).toBe(false);
    expect(verifyGitHubSignature("secret", body, null)).toBe(false);
  });

  test("route-agnostic handler verifies headers and delegates valid pushes", async () => {
    const body = JSON.stringify({ ref: "refs/heads/main" });
    const signature = `sha256=${createHmac("sha256", "secret").update(body).digest("hex")}`;
    const received: string[] = [];
    const handler = createGitHubWebhookHandler(
      {
        receive: async (input) => {
          received.push(input.deliveryId);
          return { status: 202, body: { status: "queued" } };
        },
      },
      "secret",
    );

    const response = await handler(
      new Request("http://local/webhooks/github", {
        method: "POST",
        headers: {
          "x-github-delivery": "delivery-1",
          "x-github-event": "push",
          "x-hub-signature-256": signature,
        },
        body,
      }),
    );

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ status: "queued" });
    expect(received).toEqual(["delivery-1"]);
  });
});

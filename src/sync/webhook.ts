import { createHmac, timingSafeEqual } from "node:crypto";

export interface WebhookOutcome {
  status: number;
  body: Record<string, unknown>;
}

export interface GitHubWebhookEngine {
  receive(input: {
    deliveryId: string;
    eventType: string;
    rawBody: string;
  }): Promise<WebhookOutcome>;
}

export function verifyGitHubSignature(
  secret: string,
  rawBody: string | Uint8Array,
  signature: string | null,
): boolean {
  if (!signature?.startsWith("sha256=")) {
    return false;
  }
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const actual = signature.slice("sha256=".length);
  if (expected.length !== actual.length) {
    return false;
  }
  return timingSafeEqual(Buffer.from(expected, "utf8"), Buffer.from(actual, "utf8"));
}

function jsonResponse(outcome: WebhookOutcome): Response {
  return new Response(JSON.stringify(outcome.body), {
    status: outcome.status,
    headers: { "content-type": "application/json" },
  });
}

export function createGitHubWebhookHandler(
  engine: GitHubWebhookEngine,
  secret: string,
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (request.method !== "POST") {
      return jsonResponse({ status: 405, body: { error: "method_not_allowed" } });
    }

    const rawBody = await request.text();
    const signature = request.headers.get("x-hub-signature-256");
    if (!verifyGitHubSignature(secret, rawBody, signature)) {
      return jsonResponse({ status: 401, body: { error: "invalid_signature" } });
    }

    const deliveryId = request.headers.get("x-github-delivery");
    const eventType = request.headers.get("x-github-event");
    if (!deliveryId || !eventType) {
      return jsonResponse({ status: 400, body: { error: "missing_github_headers" } });
    }

    return jsonResponse(
      await engine.receive({
        deliveryId,
        eventType,
        rawBody,
      }),
    );
  };
}

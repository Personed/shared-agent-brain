import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { BrainDatabase } from "../db/client";
import type { EmbeddingRuntime } from "../domain/embeddings";
import { createBrainMcpServer } from "../mcp/server";
import { isRequestAuthorized } from "./auth";

export interface AdditionalRoute {
  method?: string | undefined;
  path: string;
  handler: (request: Request) => Response | Promise<Response>;
}

export interface BrainHttpOptions {
  brain: BrainDatabase;
  tokenHashes: string[];
  additionalRoutes?: AdditionalRoute[] | undefined;
  embedding?: EmbeddingRuntime | undefined;
}

export function createHttpHandler(options: BrainHttpOptions) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);

    if (url.pathname === "/healthz") {
      return json({ status: "ok", service: "shared-agent-brain" });
    }

    const additionalRoute = options.additionalRoutes?.find(
      (route) =>
        route.path === url.pathname &&
        (!route.method || route.method.toUpperCase() === request.method.toUpperCase()),
    );
    if (additionalRoute) {
      return additionalRoute.handler(request);
    }

    if (url.pathname !== "/mcp") {
      return json({ error: "not_found" }, 404);
    }

    if (!isRequestAuthorized(request, options.tokenHashes)) {
      return json({ error: "unauthorized" }, 401, {
        "WWW-Authenticate": 'Bearer realm="shared-agent-brain"',
      });
    }

    if (request.method !== "POST") {
      return json(
        {
          jsonrpc: "2.0",
          error: { code: -32000, message: "Method not allowed." },
          id: null,
        },
        405,
      );
    }

    const transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: true,
    });
    const server = createBrainMcpServer(options.brain, options.embedding);
    await server.connect(transport);
    return transport.handleRequest(request);
  };
}

export function startHttpServer(options: BrainHttpOptions & { port: number; hostname?: string }) {
  const fetch = createHttpHandler(options);
  return Bun.serve({
    port: options.port,
    hostname: options.hostname ?? "0.0.0.0",
    fetch,
  });
}

function json(value: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json",
      ...headers,
    },
  });
}

import { describe, expect, test } from "bun:test";
import { createRemoteEmbeddingProvider } from "../../src/sync/embeddings";

describe("remote embedding provider", () => {
  test("batches and truncates OpenAI-compatible embedding requests", async () => {
    const calls: Array<{
      url: string;
      body: { input: string[]; model: string; dimensions?: number };
    }> = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        input: string[];
        model: string;
        dimensions?: number;
      };
      calls.push({ url: String(input), body });
      return new Response(
        JSON.stringify({
          data: body.input.map((_, index) => ({ index, embedding: [index, index + 1] })),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const provider = createRemoteEmbeddingProvider({
      apiKey: "test-key",
      baseUrl: "https://embeddings.example/v1/",
      model: "test-model",
      maxBatchSize: 2,
      maxInputChars: 5,
      dimensions: 2,
      fetchImpl,
    });
    const embeddings = await provider.embed(["abcdef", "xy", "123456"]);

    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe("https://embeddings.example/v1/embeddings");
    expect(calls[0]?.body).toEqual({ input: ["abcde", "xy"], model: "test-model", dimensions: 2 });
    expect(calls[1]?.body.input).toEqual(["12345"]);
    expect(embeddings).toEqual([
      [0, 1],
      [1, 2],
      [0, 1],
    ]);
  });

  test("fails safely without exposing provider response bodies or api keys", async () => {
    const fetchImpl = (async () =>
      new Response("secret-token upstream failure", { status: 500 })) as unknown as typeof fetch;
    const provider = createRemoteEmbeddingProvider({ apiKey: "secret-token", fetchImpl });

    await expect(provider.embed(["text"])).rejects.toThrow("status 500");
    await expect(provider.embed(["text"])).rejects.not.toThrow("secret-token upstream failure");
  });

  test("rejects misaligned embedding response indexes", async () => {
    const provider = createRemoteEmbeddingProvider({
      apiKey: "test-key",
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            data: [
              { index: 0, embedding: [1, 0] },
              { index: 0, embedding: [0, 1] },
            ],
          }),
          { status: 200 },
        )) as unknown as typeof fetch,
    });

    await expect(provider.embed(["one", "two"])).rejects.toThrow("invalid response");
  });

  test("rejects malformed embedding responses", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ data: [{ index: 0, embedding: [Number.NaN] }] }), {
        status: 200,
      })) as unknown as typeof fetch;
    const provider = createRemoteEmbeddingProvider({ apiKey: "test-key", fetchImpl });

    await expect(provider.embed(["text"])).rejects.toThrow("invalid embedding");
  });
});

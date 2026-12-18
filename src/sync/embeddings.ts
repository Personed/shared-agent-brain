export interface RemoteEmbeddingProviderOptions {
  apiKey: string;
  model?: string | undefined;
  dimensions?: number | undefined;
  baseUrl?: string | undefined;
  timeoutMs?: number | undefined;
  maxBatchSize?: number | undefined;
  maxInputChars?: number | undefined;
  fetchImpl?: typeof fetch | undefined;
}

export interface EmbeddingProvider {
  model: string;
  dimensions?: number | undefined;
  embed(texts: string[]): Promise<number[][]>;
}

const DEFAULT_MODEL = "text-embedding-3-small";
const DEFAULT_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_BATCH_SIZE = 32;
const DEFAULT_MAX_INPUT_CHARS = 8192;

type EmbeddingsResponse = {
  data?: Array<{
    index?: number;
    embedding?: number[];
  }>;
};

export function createRemoteEmbeddingProvider(
  options: RemoteEmbeddingProviderOptions,
): EmbeddingProvider {
  if (!options.apiKey) {
    throw new Error("embedding provider apiKey is required");
  }
  const model = options.model ?? DEFAULT_MODEL;
  const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  const timeoutMs = Math.max(1, Math.trunc(options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const maxBatchSize = Math.max(1, Math.trunc(options.maxBatchSize ?? DEFAULT_BATCH_SIZE));
  const maxInputChars = Math.max(1, Math.trunc(options.maxInputChars ?? DEFAULT_MAX_INPUT_CHARS));
  const fetchImpl = options.fetchImpl ?? fetch;

  return {
    model,
    dimensions: options.dimensions,
    async embed(texts: string[]) {
      if (texts.length === 0) {
        return [];
      }
      const embeddings: number[][] = [];
      for (let offset = 0; offset < texts.length; offset += maxBatchSize) {
        const batch = texts
          .slice(offset, offset + maxBatchSize)
          .map((text) => text.slice(0, maxInputChars));
        const response = await fetchImpl(`${baseUrl}/embeddings`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${options.apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model,
            input: batch,
            ...(options.dimensions ? { dimensions: options.dimensions } : {}),
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) {
          throw new Error(`embedding provider request failed with status ${response.status}`);
        }
        const payload = (await response.json()) as EmbeddingsResponse;
        if (!Array.isArray(payload.data) || payload.data.length !== batch.length) {
          throw new Error("embedding provider returned an invalid response");
        }
        const ordered = [...payload.data].sort(
          (left, right) => (left.index ?? 0) - (right.index ?? 0),
        );
        if (ordered.some((item, index) => item.index !== index)) {
          throw new Error("embedding provider returned an invalid response");
        }
        embeddings.push(
          ...ordered.map((item) => {
            if (
              !Array.isArray(item.embedding) ||
              item.embedding.some((value) => !Number.isFinite(value))
            ) {
              throw new Error("embedding provider returned an invalid embedding");
            }
            return item.embedding;
          }),
        );
      }
      return embeddings;
    },
  };
}

import type { Logger } from "../obs/log";
import { type EmbeddingProvider, createRemoteEmbeddingProvider } from "../sync/embeddings";

export interface EmbeddingRuntime {
  provider: EmbeddingProvider;
  dimensions: number;
  extensionPath?: string | undefined;
  logger?: Logger | undefined;
}

export interface EmbeddingRuntimeOptions {
  enabled: boolean;
  apiKey?: string | undefined;
  model?: string | undefined;
  dimensions?: number | undefined;
  baseUrl?: string | undefined;
  timeoutMs?: number | undefined;
  batchSize?: number | undefined;
  maxInputChars?: number | undefined;
  extensionPath?: string | undefined;
  logger?: Logger | undefined;
}

export function createEmbeddingRuntime(
  options: EmbeddingRuntimeOptions,
): EmbeddingRuntime | undefined {
  if (!options.enabled) {
    return undefined;
  }
  if (!options.apiKey) {
    throw new Error("EMBEDDING_API_KEY is required when ENABLE_EMBEDDINGS=true");
  }
  const dimensions = Math.max(1, Math.trunc(options.dimensions ?? 1536));
  return {
    provider: createRemoteEmbeddingProvider({
      apiKey: options.apiKey,
      model: options.model,
      dimensions,
      baseUrl: options.baseUrl,
      timeoutMs: options.timeoutMs,
      maxBatchSize: options.batchSize,
      maxInputChars: options.maxInputChars,
    }),
    dimensions,
    extensionPath: options.extensionPath,
    logger: options.logger,
  };
}

export async function embedTextsSafely(
  runtime: EmbeddingRuntime | undefined,
  texts: string[],
): Promise<(number[] | null)[]> {
  if (!runtime || texts.length === 0) {
    return texts.map(() => null);
  }
  try {
    const embeddings = await runtime.provider.embed(texts);
    if (
      embeddings.length !== texts.length ||
      embeddings.some(
        (embedding) =>
          embedding.length !== runtime.dimensions ||
          embedding.some((value) => !Number.isFinite(value)),
      )
    ) {
      throw new Error("embedding provider returned dimensions inconsistent with search_vec");
    }
    return embeddings;
  } catch (error) {
    runtime.logger?.warn("embedding provider failed; continuing with FTS only", { error });
    return texts.map(() => null);
  }
}

export function vectorOptions(runtime: EmbeddingRuntime | undefined) {
  return {
    enabled: runtime !== undefined,
    dimensions: runtime?.dimensions,
    extensionPath: runtime?.extensionPath,
  };
}

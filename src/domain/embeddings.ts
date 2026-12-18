import type { Logger } from "../obs/log";
import { type EmbeddingProvider, createRemoteEmbeddingProvider } from "../sync/embeddings";

export interface EmbeddingRuntime {
  provider: EmbeddingProvider;
  dimensions: number;
  extensionPath?: string | undefined;
  logger?: Logger | undefined;
  failureCooldownMs?: number | undefined;
  circuitOpenUntil?: number | undefined;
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
  failureCooldownMs?: number | undefined;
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
  const dimensions = Math.max(1, Math.trunc(options.dimensions ?? 256));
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
    failureCooldownMs: Math.max(1, Math.trunc(options.failureCooldownMs ?? 60_000)),
    circuitOpenUntil: 0,
  };
}

export async function embedTextsSafely(
  runtime: EmbeddingRuntime | undefined,
  texts: string[],
): Promise<(number[] | null)[]> {
  if (!runtime || texts.length === 0) {
    return texts.map(() => null);
  }
  const now = Date.now();
  const circuitOpenUntil = runtime.circuitOpenUntil ?? 0;
  if (circuitOpenUntil > now) {
    runtime.logger?.debug("embedding provider circuit open; continuing with FTS only", {
      retryInMs: circuitOpenUntil - now,
    });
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
    runtime.circuitOpenUntil = 0;
    return embeddings;
  } catch (error) {
    runtime.circuitOpenUntil = Date.now() + (runtime.failureCooldownMs ?? 60_000);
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

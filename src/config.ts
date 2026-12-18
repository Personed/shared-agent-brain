import { dirname, join } from "node:path";
import { z } from "zod";

const commaSeparated = z
  .string()
  .optional()
  .transform(
    (value) =>
      value
        ?.split(",")
        .map((item) => item.trim())
        .filter(Boolean) ?? [],
  );

const envSchema = z
  .object({
    DB_PATH: z.string().min(1).default("./brain.db"),
    BACKUP_DIR: z.string().min(1).optional(),
    LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    GITHUB_WEBHOOK_SECRET: z.string().optional(),
    GITHUB_TOKEN: z.string().optional(),
    AGENT_TOKEN_HASHES: commaSeparated,
    REPO_ALLOWLIST: commaSeparated,
    ENABLE_EMBEDDINGS: z
      .enum(["true", "false", "1", "0"])
      .default("false")
      .transform((value) => value === "true" || value === "1"),
    EMBEDDING_API_KEY: z.string().optional(),
    EMBEDDING_MODEL: z.string().min(1).default("text-embedding-3-small"),
    EMBEDDING_DIMENSIONS: z.coerce.number().int().min(1).max(4096).default(1536),
    EMBEDDING_BASE_URL: z.string().url().default("https://api.openai.com/v1"),
    EMBEDDING_TIMEOUT_MS: z.coerce.number().int().min(1).default(10_000),
    EMBEDDING_BATCH_SIZE: z.coerce.number().int().min(1).max(128).default(32),
    EMBEDDING_MAX_INPUT_CHARS: z.coerce.number().int().min(256).max(32_000).default(8192),
  })
  .transform((env) => ({
    dbPath: env.DB_PATH,
    backupDir: env.BACKUP_DIR ?? join(dirname(env.DB_PATH), "backups"),
    logLevel: env.LOG_LEVEL,
    port: env.PORT,
    githubWebhookSecret: env.GITHUB_WEBHOOK_SECRET,
    githubToken: env.GITHUB_TOKEN,
    agentTokenHashes: env.AGENT_TOKEN_HASHES,
    repoAllowlist: env.REPO_ALLOWLIST,
    enableEmbeddings: env.ENABLE_EMBEDDINGS,
    embeddingApiKey: env.EMBEDDING_API_KEY,
    embeddingModel: env.EMBEDDING_MODEL,
    embeddingDimensions: env.EMBEDDING_DIMENSIONS,
    embeddingBaseUrl: env.EMBEDDING_BASE_URL,
    embeddingTimeoutMs: env.EMBEDDING_TIMEOUT_MS,
    embeddingBatchSize: env.EMBEDDING_BATCH_SIZE,
    embeddingMaxInputChars: env.EMBEDDING_MAX_INPUT_CHARS,
  }));

export type Config = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  if (parsed.data.enableEmbeddings && !parsed.data.embeddingApiKey) {
    throw new Error(
      "Invalid environment configuration: EMBEDDING_API_KEY is required when ENABLE_EMBEDDINGS=true",
    );
  }
  return parsed.data;
}

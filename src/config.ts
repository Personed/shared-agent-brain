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
  return parsed.data;
}

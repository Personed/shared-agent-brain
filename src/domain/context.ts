import { type BrainDatabase, all, get } from "../db/client";
import { type HybridSearchHit, hybridSearchIndex } from "../db/hybrid";
import { type SearchHit, searchIndex } from "../db/search";
import { type EmbeddingRuntime, embedTextsSafely, vectorOptions } from "./embeddings";

export interface ProjectContextInput {
  project: string;
  scope?: string | undefined;
  query?: string | undefined;
  maxTokens?: number | undefined;
}

type ProjectRow = {
  id: number;
  slug: string;
  repo_full_name: string | null;
  created_at: string;
};

type ContextBundle = {
  project: ProjectRow;
  decisions: unknown[];
  checkpoints: unknown[];
  active_locks: unknown[];
  open_tasks: unknown[];
  architecture_log: unknown[];
  search_results: (SearchHit | HybridSearchHit)[];
  markdown: string;
};

const DEFAULT_MAX_TOKENS = 2000;
const CHARS_PER_TOKEN = 4;

export async function getProjectContext(
  brain: BrainDatabase,
  input: ProjectContextInput,
  embedding?: EmbeddingRuntime,
): Promise<ContextBundle> {
  const projectExists = brain.read(
    (db) =>
      get<{ id: number }>(db, "SELECT id FROM projects WHERE slug = ?", [input.project]) !== null,
  );
  if (!projectExists) {
    throw new Error(`project not found: ${input.project}`);
  }
  const [queryEmbedding] = input.query ? await embedTextsSafely(embedding, [input.query]) : [null];
  return brain.read((db) => {
    const project = get<ProjectRow>(db, "SELECT * FROM projects WHERE slug = ?", [input.project]);
    if (!project) {
      throw new Error(`project not found: ${input.project}`);
    }

    const scope = input.scope ?? "all";
    const include = (section: string) => scope === "all" || scope === section;
    const decisions = include("decisions")
      ? all(db, "SELECT * FROM decisions WHERE project_id = ? ORDER BY id DESC LIMIT 10", [
          project.id,
        ])
      : [];
    const checkpoints = include("checkpoints")
      ? all(db, "SELECT * FROM checkpoints WHERE project_id = ? ORDER BY id DESC LIMIT 5", [
          project.id,
        ])
      : [];
    const activeLocks = include("locks")
      ? all(
          db,
          `SELECT * FROM locks
           WHERE project_id = ? AND released_at IS NULL AND expires_at > ?
           ORDER BY expires_at`,
          [project.id, new Date().toISOString()],
        )
      : [];
    const openTasks = include("tasks")
      ? all(
          db,
          `SELECT * FROM tasks
           WHERE project_id = ? AND status IN ('todo', 'in_progress', 'blocked', 'review')
           ORDER BY updated_at DESC`,
          [project.id],
        )
      : [];
    const architectureCutoff = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
    const architectureLog = include("architecture")
      ? all(
          db,
          `SELECT * FROM architecture_log
           WHERE project_id = ? AND created_at >= ?
           ORDER BY id DESC LIMIT 20`,
          [project.id, architectureCutoff],
        )
      : [];
    const searchResults = input.query
      ? queryEmbedding && embedding
        ? hybridSearchIndex(db, input.query, queryEmbedding, {
            ...vectorOptions(embedding),
            projectId: project.id,
            limit: 10,
          })
        : searchIndex(db, input.query, { projectId: project.id, limit: 10 })
      : [];

    const bundle = {
      project,
      decisions,
      checkpoints,
      active_locks: activeLocks,
      open_tasks: openTasks,
      architecture_log: architectureLog,
      search_results: searchResults,
    } satisfies Omit<ContextBundle, "markdown">;

    const maxChars = Math.max(256, (input.maxTokens ?? DEFAULT_MAX_TOKENS) * CHARS_PER_TOKEN);
    trimToBudget(bundle, maxChars);
    return {
      ...bundle,
      markdown: renderMarkdown(bundle, maxChars),
    };
  });
}

function trimToBudget(bundle: Omit<ContextBundle, "markdown">, maxChars: number) {
  const estimated = () => JSON.stringify(bundle).length;
  const sections = [
    bundle.search_results,
    bundle.architecture_log,
    bundle.open_tasks,
    bundle.active_locks,
    bundle.checkpoints,
    bundle.decisions,
  ];
  while (estimated() > maxChars && sections.some((rows) => rows.length > 0)) {
    for (const rows of sections) {
      if (estimated() <= maxChars) {
        break;
      }
      rows.pop();
    }
    if (sections.every((rows) => rows.length === 0)) {
      break;
    }
  }
}

function renderMarkdown(bundle: Omit<ContextBundle, "markdown">, maxChars: number) {
  const lines = [
    `# Project context: ${bundle.project.slug}`,
    "",
    `Repository: ${bundle.project.repo_full_name ?? "not configured"}`,
    "",
  ];
  section(
    lines,
    "Recent decisions",
    bundle.decisions,
    (row) => `- ${stringField(row, "title")}: ${stringField(row, "decision")}`,
  );
  section(
    lines,
    "Latest checkpoints",
    bundle.checkpoints,
    (row) => `- ${stringField(row, "agent")}: ${stringField(row, "summary")}`,
  );
  section(
    lines,
    "Active locks",
    bundle.active_locks,
    (row) =>
      `- ${stringField(row, "target_type")}:${stringField(row, "target")} held by ${stringField(row, "agent")} until ${stringField(row, "expires_at")}`,
  );
  section(
    lines,
    "Open tasks",
    bundle.open_tasks,
    (row) =>
      `- #${stringField(row, "id")} [${stringField(row, "status")}] ${stringField(row, "title")}`,
  );
  section(
    lines,
    "Architecture changes",
    bundle.architecture_log,
    (row) => `- ${stringField(row, "path")}: ${stringField(row, "summary")}`,
  );
  section(
    lines,
    "Search hits",
    bundle.search_results,
    (row) => `- ${row.kind}:${row.refId} ${row.title}`,
  );

  const rendered = lines.join("\n").trim();
  if (rendered.length <= maxChars) {
    return rendered;
  }
  return `${rendered.slice(0, Math.max(0, maxChars - 15)).trimEnd()}\n\n[truncated]`;
}

function section<T>(lines: string[], title: string, rows: T[], render: (row: T) => string) {
  if (rows.length === 0) {
    return;
  }
  lines.push(`## ${title}`);
  for (const row of rows) {
    lines.push(render(row));
  }
  lines.push("");
}

function stringField(row: unknown, field: string) {
  if (typeof row !== "object" || row === null) {
    return "";
  }
  const value = (row as Record<string, unknown>)[field];
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

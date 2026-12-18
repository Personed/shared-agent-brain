import type { BrainDatabase } from "../db/client";
import { BrainRepository } from "../db/repository";
import type { EmbeddingRuntime } from "./embeddings";

export interface RememberDecisionInput {
  project: string;
  title: string;
  decision: string;
  rationale: string;
  alternatives?: string | undefined;
  tags?: string[] | undefined;
  refs?: string[] | undefined;
  supersedes_id?: number | undefined;
  agent?: string | undefined;
}

export async function rememberDecision(
  brain: BrainDatabase,
  input: RememberDecisionInput,
  embedding?: EmbeddingRuntime,
) {
  const repository = new BrainRepository(brain, embedding);
  const project = await repository.ensureProject(input.project);
  const decisionId = await repository.addDecision({
    projectId: project.id,
    title: input.title,
    decision: input.decision,
    rationale: input.rationale,
    alternatives: input.alternatives ?? null,
    tags: input.tags ? JSON.stringify(input.tags) : null,
    refs: input.refs ? JSON.stringify(input.refs) : null,
    supersedesId: input.supersedes_id ?? null,
    authorAgent: input.agent ?? "unknown",
  });
  return {
    decision_id: decisionId,
    project: project.slug,
    supersedes_id: input.supersedes_id ?? null,
  };
}

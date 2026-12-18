import type { BrainDatabase } from "../db/client";
import { BrainRepository } from "../db/repository";
import type { EmbeddingRuntime } from "./embeddings";

export interface RecordCheckpointInput {
  project: string;
  agent: string;
  summary: string;
  files_touched?: string[] | undefined;
  next_steps?: string | undefined;
  branch?: string | undefined;
  commit?: string | undefined;
}

export async function recordCheckpoint(
  brain: BrainDatabase,
  input: RecordCheckpointInput,
  embedding?: EmbeddingRuntime,
) {
  const repository = new BrainRepository(brain, embedding);
  const project = await repository.ensureProject(input.project);
  const checkpointId = await repository.addCheckpoint({
    projectId: project.id,
    agent: input.agent,
    summary: input.summary,
    filesTouched: input.files_touched ? JSON.stringify(input.files_touched) : null,
    nextSteps: input.next_steps ?? null,
    branch: input.branch ?? null,
    commitSha: input.commit ?? null,
  });
  return {
    checkpoint_id: checkpointId,
    project: project.slug,
  };
}

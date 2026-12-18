import { type BrainDatabase, get } from "../db/client";
import { BrainRepository } from "../db/repository";

export interface UpdateTaskStatusInput {
  project: string;
  task_id: number;
  status: "todo" | "in_progress" | "blocked" | "review" | "done";
  agent?: string | undefined;
  note?: string | undefined;
}

type TaskRow = {
  id: number;
  project_id: number;
  status: UpdateTaskStatusInput["status"];
  title: string;
};

export async function updateTaskStatus(brain: BrainDatabase, input: UpdateTaskStatusInput) {
  const repository = new BrainRepository(brain);
  const project = await repository.ensureProject(input.project);
  const agent = input.agent ?? "unknown";
  const task = brain.read((db) =>
    get<TaskRow>(db, "SELECT id, project_id, status, title FROM tasks WHERE id = ?", [
      input.task_id,
    ]),
  );
  if (!task || task.project_id !== project.id) {
    throw new Error(`task not found in project ${input.project}: ${input.task_id}`);
  }

  const transition = await repository.transitionTaskWithLock({
    projectId: project.id,
    taskId: input.task_id,
    toStatus: input.status,
    agent,
    note: input.note ?? null,
    acquireLock: input.status === "in_progress",
    releaseLock: input.status === "done" || input.status === "todo",
  });

  return {
    task_id: input.task_id,
    project: project.slug,
    from_status: transition.from,
    to_status: transition.to,
    lock: transition.lock,
  };
}

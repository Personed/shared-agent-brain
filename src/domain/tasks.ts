import { type BrainDatabase, get } from "../db/client";
import { BrainRepository } from "../db/repository";
import { acquireTaskLock, releaseTaskLock } from "./locks";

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

  const transition = await repository.transitionTask(
    input.task_id,
    input.status,
    agent,
    input.note ?? null,
  );

  let lock: unknown = null;
  if (input.status === "in_progress") {
    lock = await acquireTaskLock(brain, {
      projectId: project.id,
      taskId: input.task_id,
      agent,
    });
  }

  if (input.status === "done" || input.status === "todo") {
    await releaseTaskLock(brain, {
      projectId: project.id,
      taskId: input.task_id,
      agent,
    });
  }

  return {
    task_id: input.task_id,
    project: project.slug,
    from_status: transition.from,
    to_status: transition.to,
    lock,
  };
}

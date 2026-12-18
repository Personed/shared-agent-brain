import { run } from "../db/client";
import type { BrainDatabase } from "../db/client";
import { BrainRepository } from "../db/repository";
import type { Logger } from "../obs/log";
import { writeArchitectureLogs } from "./archlog";
import { type DiffChangeType, type DiffFileChange, isGeneratedPath, parseFilePatch } from "./diff";
import { FileTooLargeError, GitHubApiError, type GitHubClient } from "./github";
import { BoundedQueue, type QueueStats } from "./queue";
import { extractSymbols, languageForPath } from "./symbols";
import type { WebhookOutcome } from "./webhook";

export interface GitHubPushPayload {
  ref?: string;
  before?: string;
  after?: string;
  repository?: {
    full_name?: string;
    default_branch?: string;
  };
}

interface QueuedPush {
  deliveryId: string;
  repo: string;
  before: string;
  after: string;
}

export interface GitHubSyncEngineOptions {
  brain: BrainDatabase;
  github: GitHubClient;
  repoAllowlist?: string[];
  repository?: BrainRepository;
  queueCapacity?: number;
  queueConcurrency?: number;
  maxFileBytes?: number;
  generatedPathPatterns?: RegExp[];
  architecturePathPatterns?: RegExp[];
  retryDelaysMs?: number[];
  logger?: Logger;
  sleep?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parsePayload(rawBody: string): GitHubPushPayload | null {
  try {
    const parsed = JSON.parse(rawBody) as GitHubPushPayload;
    return typeof parsed === "object" && parsed !== null ? parsed : null;
  } catch {
    return null;
  }
}

function changeType(status: string): DiffChangeType {
  if (status === "added") {
    return "added";
  }
  if (status === "removed") {
    return "removed";
  }
  if (status === "renamed") {
    return "renamed";
  }
  return "modified";
}

export class GitHubSyncEngine {
  private readonly brain: BrainDatabase;
  private readonly github: GitHubClient;
  private readonly repository: BrainRepository;
  private readonly repoAllowlist: Set<string>;
  private readonly maxFileBytes: number;
  private readonly generatedPathPatterns?: RegExp[] | undefined;
  private readonly architecturePathPatterns?: RegExp[] | undefined;
  private readonly retryDelaysMs: number[];
  private readonly logger?: Logger | undefined;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly queue: BoundedQueue<QueuedPush>;

  constructor(options: GitHubSyncEngineOptions) {
    this.brain = options.brain;
    this.github = options.github;
    this.repository = options.repository ?? new BrainRepository(options.brain);
    this.repoAllowlist = new Set(options.repoAllowlist ?? []);
    this.maxFileBytes = options.maxFileBytes ?? 512 * 1024;
    this.generatedPathPatterns = options.generatedPathPatterns;
    this.architecturePathPatterns = options.architecturePathPatterns;
    this.retryDelaysMs = options.retryDelaysMs ?? [1_000, 5_000, 15_000];
    this.logger = options.logger;
    this.sleep = options.sleep ?? defaultSleep;
    this.queue = new BoundedQueue<QueuedPush>({
      concurrency: options.queueConcurrency ?? 1,
      capacity: options.queueCapacity ?? 100,
      worker: (item) => this.processWithRetries(item),
      onError: (error, item) => {
        this.logger?.error("github sync worker failed", {
          deliveryId: item.deliveryId,
          error,
        });
      },
    });
  }

  stats(): QueueStats {
    return this.queue.stats();
  }

  async drain(): Promise<void> {
    await this.queue.drain();
  }

  close(): void {
    this.queue.close();
  }

  async receive(input: {
    deliveryId: string;
    eventType: string;
    rawBody: string;
  }): Promise<WebhookOutcome> {
    if (input.eventType !== "push") {
      return { status: 202, body: { status: "ignored", reason: "event" } };
    }

    const payload = parsePayload(input.rawBody);
    const repo = payload?.repository?.full_name;
    const before = payload?.before;
    const after = payload?.after;
    if (!payload || !repo || !before || !after) {
      return { status: 400, body: { error: "invalid_push_payload" } };
    }
    if (this.repoAllowlist.size > 0 && !this.repoAllowlist.has(repo)) {
      return { status: 202, body: { status: "ignored", reason: "repo_allowlist" } };
    }

    const defaultBranch = payload.repository?.default_branch ?? "main";
    if (payload.ref !== `refs/heads/${defaultBranch}`) {
      return { status: 202, body: { status: "ignored", reason: "branch" } };
    }

    const inserted = await this.insertDelivery(input.deliveryId);
    if (!inserted) {
      return { status: 200, body: { status: "duplicate" } };
    }

    const queued = this.queue.enqueue({
      deliveryId: input.deliveryId,
      repo,
      before,
      after,
    });
    if (!queued) {
      await this.deleteDelivery(input.deliveryId);
      return { status: 503, body: { error: "sync_queue_full" } };
    }

    return { status: 202, body: { status: "queued" } };
  }

  private async processWithRetries(item: QueuedPush): Promise<void> {
    let lastError: unknown;
    const attempts = Math.max(1, this.retryDelaysMs.length);

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        await this.markDelivery(item.deliveryId, "processing");
        await this.processOnce(item);
        await this.markDelivery(item.deliveryId, "done");
        this.logger?.info("github sync delivery processed", {
          deliveryId: item.deliveryId,
          repo: item.repo,
          after: item.after,
        });
        return;
      } catch (error) {
        lastError = error;
        if (attempt + 1 < attempts) {
          const rateLimitDelay = error instanceof GitHubApiError ? error.retryAfterMs : undefined;
          await this.sleep(Math.max(this.retryDelaysMs[attempt] ?? 1_000, rateLimitDelay ?? 0));
        }
      }
    }

    await this.markDelivery(item.deliveryId, "failed");
    this.logger?.error("github sync delivery failed", {
      deliveryId: item.deliveryId,
      repo: item.repo,
      error: lastError,
    });
  }

  private async processOnce(item: QueuedPush): Promise<void> {
    const project = await this.repository.ensureProject(item.repo, item.repo);
    const compare = await this.github.compare(item.repo, item.before, item.after);
    const changes: DiffFileChange[] = [];

    for (const file of compare.files ?? []) {
      const type = changeType(file.status);
      const change = parseFilePatch(file.filename, file.patch ?? "", type, {
        maxFileBytes: this.maxFileBytes,
        ...(this.generatedPathPatterns
          ? { generatedPathPatterns: this.generatedPathPatterns }
          : {}),
      });
      if (file.previous_filename) {
        change.previousPath = file.previous_filename;
      }
      changes.push(change);

      if (isGeneratedPath(file.filename, this.generatedPathPatterns) || change.binary) {
        continue;
      }

      if (change.previousPath) {
        await this.repository.replaceFileSymbols(
          project.id,
          change.previousPath,
          item.after,
          languageForPath(change.previousPath) ?? "unknown",
          [],
          true,
        );
      }

      if (type === "removed") {
        await this.repository.replaceFileSymbols(
          project.id,
          file.filename,
          item.after,
          languageForPath(file.filename) ?? "unknown",
          [],
          true,
        );
        continue;
      }

      let content: string;
      try {
        content = await this.github.getFileText(
          item.repo,
          file.filename,
          item.after,
          this.maxFileBytes,
        );
      } catch (error) {
        if (error instanceof FileTooLargeError) {
          this.logger?.warn("skipping oversized file during github sync", {
            path: file.filename,
            repo: item.repo,
          });
          continue;
        }
        throw error;
      }

      if (content.includes("\0")) {
        this.logger?.warn("skipping binary file during github sync", {
          path: file.filename,
          repo: item.repo,
        });
        continue;
      }

      const symbols = extractSymbols(file.filename, content);
      await this.repository.replaceFileSymbols(
        project.id,
        file.filename,
        item.after,
        languageForPath(file.filename) ?? "unknown",
        symbols,
        false,
      );
    }

    await writeArchitectureLogs({
      repository: this.repository,
      projectId: project.id,
      sha: item.after,
      changes,
      ...(this.architecturePathPatterns ? { patterns: this.architecturePathPatterns } : {}),
    });
    await this.recordCommit(project.id, item.after);
  }

  private async insertDelivery(deliveryId: string): Promise<boolean> {
    return this.brain.writeTransaction((db) => {
      const result = run(
        db,
        "INSERT OR IGNORE INTO sync_deliveries(delivery_id, status) VALUES (?, 'queued')",
        [deliveryId],
      );
      return result.changes > 0;
    });
  }

  private async deleteDelivery(deliveryId: string): Promise<void> {
    await this.brain.writeTransaction((db) => {
      run(db, "DELETE FROM sync_deliveries WHERE delivery_id = ?", [deliveryId]);
    });
  }

  private async markDelivery(deliveryId: string, status: string): Promise<void> {
    await this.brain.writeTransaction((db) => {
      run(db, "UPDATE sync_deliveries SET status = ? WHERE delivery_id = ?", [status, deliveryId]);
    });
  }

  private async recordCommit(projectId: number, sha: string): Promise<void> {
    await this.brain.writeTransaction((db) => {
      run(db, "INSERT OR IGNORE INTO commits_index(project_id, sha) VALUES (?, ?)", [
        projectId,
        sha,
      ]);
    });
  }
}

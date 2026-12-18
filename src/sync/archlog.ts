import type { BrainRepository } from "../db/repository";
import type { DiffChangeType, DiffFileChange } from "./diff";

export const DEFAULT_ARCHITECTURE_PATH_PATTERNS = [
  /^docs\//,
  /(^|\/)ADR[-_]?/i,
  /(^|\/)architecture\//i,
  /(^|\/)(schema|migrations?)\//i,
  /(^|\/)(openapi|proto|graphql|config)/i,
];

export function isArchitecturePath(
  path: string,
  patterns = DEFAULT_ARCHITECTURE_PATH_PATTERNS,
): boolean {
  return patterns.some((pattern) => pattern.test(path));
}

export function summarizeArchitectureChange(change: DiffFileChange): string {
  const rename = change.previousPath ? ` from ${change.previousPath}` : "";
  return `${change.change}${rename}; +${change.additions}/-${change.deletions}; ${change.hunks.length} hunk(s)`;
}

export async function writeArchitectureLogs(options: {
  repository: BrainRepository;
  projectId: number;
  sha: string;
  changes: DiffFileChange[];
  patterns?: RegExp[];
}): Promise<number[]> {
  const inputs = options.changes
    .filter((change) => isArchitecturePath(change.path, options.patterns))
    .map((change) => ({
      projectId: options.projectId,
      sha: options.sha,
      path: change.path,
      change: change.change as DiffChangeType,
      summary: summarizeArchitectureChange(change),
    }));
  return options.repository.addArchitectureLogs(inputs);
}

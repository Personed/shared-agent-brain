export type DiffChangeType = "added" | "modified" | "removed" | "renamed";

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
}

export interface DiffFileChange {
  path: string;
  previousPath?: string;
  change: DiffChangeType;
  binary: boolean;
  truncated: boolean;
  bytes: number;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

export interface DiffParseOptions {
  maxFileBytes?: number;
  generatedPathPatterns?: RegExp[];
}

const DEFAULT_MAX_FILE_BYTES = 512 * 1024;

export const DEFAULT_GENERATED_PATH_PATTERNS = [
  /(^|\/)(dist|build|coverage|out|target)\//,
  /(^|\/)(node_modules|vendor)\//,
  /(^|\/)[^/]*\.min\.(js|css)$/,
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lock)$/,
  /(^|\/)[^/]*(generated|gen)[^/]*\./i,
];

export function isGeneratedPath(path: string, patterns = DEFAULT_GENERATED_PATH_PATTERNS): boolean {
  return patterns.some((pattern) => pattern.test(path));
}

function* iterateLines(input: string | Iterable<string>): Iterable<string> {
  if (typeof input !== "string") {
    yield* input;
    return;
  }
  let start = 0;
  while (start <= input.length) {
    const newline = input.indexOf("\n", start);
    if (newline === -1) {
      if (start < input.length) {
        yield input.slice(start);
      }
      return;
    }
    const end = newline > start && input.charCodeAt(newline - 1) === 13 ? newline - 1 : newline;
    yield input.slice(start, end);
    start = newline + 1;
  }
}

function parseHunk(line: string): DiffHunk | null {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
  if (!match) {
    return null;
  }
  return {
    oldStart: Number(match[1]),
    oldLines: Number(match[2] ?? "1"),
    newStart: Number(match[3]),
    newLines: Number(match[4] ?? "1"),
  };
}

function createFile(path: string): DiffFileChange {
  return {
    path,
    change: "modified",
    binary: false,
    truncated: false,
    bytes: 0,
    additions: 0,
    deletions: 0,
    hunks: [],
  };
}

function consumePatchLine(file: DiffFileChange, line: string, maxFileBytes: number): void {
  const hunk = parseHunk(line);
  if (hunk) {
    file.hunks.push(hunk);
  } else if (line.startsWith("+") && !line.startsWith("+++")) {
    file.additions += 1;
  } else if (line.startsWith("-") && !line.startsWith("---")) {
    file.deletions += 1;
  } else if (line.startsWith("Binary files") || line.startsWith("GIT binary patch")) {
    file.binary = true;
  }

  file.bytes += line.length + 1;
  if (file.bytes > maxFileBytes) {
    file.truncated = true;
  }
}

export function parseFilePatch(
  path: string,
  patch: string | Iterable<string>,
  change: DiffChangeType = "modified",
  options: DiffParseOptions = {},
): DiffFileChange {
  const file = createFile(path);
  file.change = change;
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  for (const line of iterateLines(patch)) {
    consumePatchLine(file, line, maxFileBytes);
  }
  return file;
}

export function parseUnifiedDiff(
  diff: string | Iterable<string>,
  options: DiffParseOptions = {},
): DiffFileChange[] {
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const generatedPatterns = options.generatedPathPatterns ?? DEFAULT_GENERATED_PATH_PATTERNS;
  const files: DiffFileChange[] = [];
  let current: DiffFileChange | null = null;

  function finishCurrent(): void {
    if (!current) {
      return;
    }
    if (!isGeneratedPath(current.path, generatedPatterns)) {
      files.push(current);
    }
    current = null;
  }

  for (const line of iterateLines(diff)) {
    if (line.startsWith("diff --git ")) {
      finishCurrent();
      const match = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
      current = createFile(match?.[2] ?? "unknown");
      continue;
    }
    if (!current) {
      continue;
    }

    if (line.startsWith("new file mode")) {
      current.change = "added";
    } else if (line.startsWith("deleted file mode")) {
      current.change = "removed";
    } else if (line.startsWith("rename from ")) {
      current.change = "renamed";
      current.previousPath = line.slice("rename from ".length);
    } else if (line.startsWith("rename to ")) {
      current.change = "renamed";
      current.path = line.slice("rename to ".length);
    } else if (line.startsWith("--- ")) {
      const marker = line.slice(4);
      if (marker === "/dev/null") {
        current.change = "added";
      }
    } else if (line.startsWith("+++ ")) {
      const marker = line.slice(4);
      if (marker === "/dev/null") {
        current.change = "removed";
      } else if (marker.startsWith("b/")) {
        current.path = marker.slice(2);
      }
    } else {
      consumePatchLine(current, line, maxFileBytes);
    }
  }
  finishCurrent();
  return files;
}

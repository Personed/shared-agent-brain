export interface GitHubCompareFile {
  filename: string;
  status: string;
  additions?: number;
  deletions?: number;
  changes?: number;
  patch?: string;
  previous_filename?: string;
}

export interface GitHubCompareResponse {
  files?: GitHubCompareFile[];
}

export interface GitHubTreeEntry {
  path?: string;
  type?: string;
  size?: number;
}

export interface GitHubTreeResponse {
  tree?: GitHubTreeEntry[];
  truncated?: boolean;
}

export class GitHubApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }

  get rateLimited(): boolean {
    return this.retryAfterMs !== undefined;
  }
}

export class FileTooLargeError extends Error {
  constructor(path: string, maxBytes: number) {
    super(`file exceeds ${maxBytes} byte cap: ${path}`);
  }
}

export interface GitHubClientOptions {
  token?: string | undefined;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

function encodeRepo(repo: string): string {
  const [owner, name] = repo.split("/");
  if (!owner || !name) {
    throw new Error(`invalid repository full name: ${repo}`);
  }
  return `${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

function encodeFilePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

function retryAfterMs(response: Response): number | undefined {
  const retryAfter = Number(response.headers.get("retry-after"));
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return retryAfter * 1000;
  }
  const remaining = response.headers.get("x-ratelimit-remaining");
  const reset = Number(response.headers.get("x-ratelimit-reset"));
  if (remaining === "0" && Number.isFinite(reset) && reset > 0) {
    return Math.max(0, reset * 1000 - Date.now());
  }
  return undefined;
}

async function readTextWithLimit(
  response: Response,
  path: string,
  maxBytes: number,
): Promise<string> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new FileTooLargeError(path, maxBytes);
  }
  if (!response.body) {
    const text = await response.text();
    if (text.length > maxBytes) {
      throw new FileTooLargeError(path, maxBytes);
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (!value) {
      continue;
    }
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new FileTooLargeError(path, maxBytes);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export class GitHubClient {
  private readonly token?: string | undefined;
  private readonly apiBaseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GitHubClientOptions = {}) {
    this.token = options.token;
    this.apiBaseUrl = (options.apiBaseUrl ?? "https://api.github.com").replace(/\/$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async compare(repo: string, before: string, after: string): Promise<GitHubCompareResponse> {
    return this.request<GitHubCompareResponse>(
      `/repos/${encodeRepo(repo)}/compare/${encodeURIComponent(before)}...${encodeURIComponent(after)}`,
    );
  }

  async listFiles(repo: string, ref: string): Promise<GitHubTreeEntry[]> {
    const response = await this.request<GitHubTreeResponse>(
      `/repos/${encodeRepo(repo)}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
    );
    if (response.truncated) {
      throw new Error(`git tree response is truncated for ${repo}@${ref}`);
    }
    return (response.tree ?? []).filter(
      (entry) => entry.type === "blob" && typeof entry.path === "string",
    );
  }

  async getFileText(repo: string, path: string, ref: string, maxBytes: number): Promise<string> {
    const response = await this.fetchImpl(
      `${this.apiBaseUrl}/repos/${encodeRepo(repo)}/contents/${encodeFilePath(path)}?ref=${encodeURIComponent(ref)}`,
      {
        headers: this.headers("application/vnd.github.raw+json"),
      },
    );
    if (!response.ok) {
      throw await this.errorFromResponse(response, `failed to fetch ${path}`);
    }
    return readTextWithLimit(response, path, maxBytes);
  }

  private async request<T>(path: string): Promise<T> {
    const response = await this.fetchImpl(`${this.apiBaseUrl}${path}`, {
      headers: this.headers("application/vnd.github+json"),
    });
    if (!response.ok) {
      throw await this.errorFromResponse(response, `GitHub API request failed: ${path}`);
    }
    return (await response.json()) as T;
  }

  private headers(accept: string): Record<string, string> {
    return {
      accept,
      "user-agent": "shared-agent-brain/0.1",
      ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
    };
  }

  private async errorFromResponse(response: Response, prefix: string): Promise<GitHubApiError> {
    const retry =
      response.status === 403 || response.status === 429 ? retryAfterMs(response) : undefined;
    let detail = response.statusText;
    try {
      const body = (await response.json()) as { message?: unknown };
      if (typeof body.message === "string") {
        detail = body.message;
      }
    } catch {
      // Keep the status text when the error body is not JSON.
    }
    return new GitHubApiError(`${prefix}: ${response.status} ${detail}`, response.status, retry);
  }
}

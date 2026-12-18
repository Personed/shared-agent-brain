# Architecture: Shared Agent Brain MCP Server

## 1. Overview

A single Bun process that exposes an MCP server over HTTP (streamable transport) and a stdio shim for local clients. State lives in one SQLite database file in WAL mode. A GitHub webhook receiver feeds a sync engine that updates the index.

```
 Cursor / Devin / Claude / Grok / TALOS
            |  MCP (HTTP or stdio shim)
            v
  +-------------------------------+        GitHub push webhook
  | MCP layer (tools, auth)       |<----------------------------+
  +-------------------------------+                             |
  | Domain services               |                             |
  |  context, decisions,          |     +-----------------------+-+
  |  checkpoints, locks, tasks    |     | Webhook receiver (HMAC) |
  +-------------------------------+     +-----------+-------------+
  | SQLite (WAL) + FTS5           |                 |
  | optional sqlite-vec           |<----+   bounded queue
  +-------------------------------+     |           |
                                       +-----+-----+
                                             | Sync engine:
                                             |  fetch diff, parse,
                                             |  symbol map, arch log
                                             +-----> GitHub REST API
```

## 2. Technology Choices

| Concern | Choice | Reason |
|---|---|---|
| Runtime | Bun | Fast startup, low memory, built-in SQLite driver (bun:sqlite) |
| Storage | SQLite, WAL, synchronous=NORMAL | Zero external services, small RAM, durable enough |
| Full-text | FTS5 (external content tables) | Built into SQLite |
| Vectors | sqlite-vec (optional, flagged) | Keeps vectors in the same file |
| MCP | Official TypeScript MCP SDK on Bun | Protocol compliance |
| Diff parsing | unified-diff parser (hand-rolled, streaming) | Low memory, no heavy deps |
| Symbol extraction | Lightweight language-aware top-level parser heuristics | Meets the strict RSS budget; tree-sitter WASM was evaluated but exceeded it |
| Hosting | Vertra Cloud container with persistent volume | Requested target |

## 3. Module Layout

```
src/
  index.ts              entrypoint, wiring, graceful shutdown
  config.ts             env parsing and validation
  server/
    http.ts             HTTP routes: /mcp, /webhooks/github, /healthz
    stdio.ts            stdio transport for local clients
    auth.ts             bearer token check (hashed tokens)
  mcp/
    tools/*.ts          one file per MCP tool with zod schema
    registry.ts         tool registration
  domain/
    context.ts          get_project_context assembly and token budgeting
    decisions.ts        remember_decision
    checkpoints.ts      record_checkpoint
    locks.ts            acquire, renew, release, list, expire
    tasks.ts            update_task_status and transition rules
  sync/
    webhook.ts          signature verify, delivery id dedupe
    queue.ts            bounded in-process queue with backpressure
    github.ts           REST client for compare and contents endpoints
    diff.ts             streaming unified diff parser
    symbols.ts          symbol extraction and mapping
    archlog.ts          architecture log writer
  db/
    client.ts           bun:sqlite open, pragmas, migrations
    migrations/*.sql    versioned schema
    search.ts           FTS5 queries
    vec.ts              sqlite-vec (feature flag)
  obs/
    log.ts              structured JSON logging
    metrics.ts          queue depth, sync lag, RSS
```

## 4. Data Model (SQLite)

```sql
projects(id INTEGER PK, slug TEXT UNIQUE, repo_full_name TEXT, created_at TEXT)

decisions(id INTEGER PK, project_id, title, decision, rationale,
          alternatives TEXT, tags TEXT, refs TEXT, supersedes_id INTEGER NULL,
          author_agent TEXT, created_at TEXT)  -- append only

checkpoints(id INTEGER PK, project_id, agent, summary, files_touched TEXT,
            next_steps TEXT, branch TEXT, commit_sha TEXT, created_at TEXT)

locks(id INTEGER PK, project_id, target_type TEXT, target TEXT,
      agent TEXT, task_id INTEGER NULL, acquired_at TEXT, expires_at TEXT,
      released_at TEXT NULL,
      UNIQUE(project_id, target_type, target) WHERE released_at IS NULL)

tasks(id INTEGER PK, project_id, key TEXT, title TEXT, status TEXT,
      assignee TEXT, updated_at TEXT)

task_events(id INTEGER PK, task_id, from_status, to_status, agent, note, created_at)

sync_deliveries(delivery_id TEXT PK, received_at TEXT, status TEXT)

commits_index(project_id, sha TEXT, indexed_at TEXT, PRIMARY KEY(project_id, sha))

files(id INTEGER PK, project_id, path TEXT, last_sha TEXT, language TEXT,
      removed INTEGER DEFAULT 0, UNIQUE(project_id, path))

symbols(id INTEGER PK, file_id, name TEXT, kind TEXT, line_start INT, line_end INT, last_sha TEXT)

architecture_log(id INTEGER PK, project_id, sha TEXT, path TEXT, change TEXT,
                 summary TEXT, created_at TEXT)

audit(id INTEGER PK, agent TEXT, action TEXT, target TEXT, created_at TEXT)

CREATE VIRTUAL TABLE search_fts USING fts5(kind, ref_id, title, body, content='');
```

Task state machine: todo -> in_progress -> review -> done; in_progress <-> blocked; any non-done state may return to todo. Done is terminal except via a new task.

## 5. Key Flows

### 5.1 get_project_context
1. Resolve project by slug.
2. Pull latest 10 decisions, latest 5 checkpoints, active locks, open tasks (todo, in_progress, blocked, review), and architecture log entries from the last 14 days.
3. If query is given, run FTS5 over search_fts and attach top hits.
4. Rank and truncate to max_tokens using a char-based estimator (about 4 chars per token).
5. Return structured JSON plus a rendered markdown summary.

### 5.2 Push webhook to index
1. Verify X-Hub-Signature-256 against the raw body. Reject on mismatch.
2. Check X-GitHub-Delivery against sync_deliveries. If present, return 200 (duplicate).
3. Accept only the default branch push event for allowlisted repos. Insert delivery row as queued, enqueue, return 202.
4. Worker calls compare API (before..after) to get changed files, then fetches patches.
5. Streaming diff parser yields per-file hunks. Skip binaries, files over 512 KB, and generated paths.
6. For supported languages, fetch file contents at after-sha, extract symbols, and diff against stored symbols (upsert and tombstone).
7. If any changed path matches architecture patterns, write architecture_log entries.
8. Update FTS rows for changed symbols and architecture entries, record commits_index, mark delivery done.
9. Failures retry with exponential backoff (3 attempts), then mark failed and log.

### 5.3 Locks
- Acquire: insert a row if no active lock exists for the target. Default TTL 30 minutes. Same agent re-acquire renews.
- Expiry: lazy expiry on read plus a sweep every minute.
- Locks are advisory; conflicting acquire returns the holder and expiry instead of failing the write.

## 6. Concurrency and Durability

- One writer connection serialized through a write queue; read connections are pooled (2 to 4).
- BEGIN IMMEDIATE for write transactions; busy_timeout 5000 ms.
- WAL checkpoint every 1000 pages with PASSIVE mode; TRUNCATE on shutdown.
- Nightly backup via VACUUM INTO to a backup path, keep 7 copies.

## 7. Memory Budget (target under 100 MB RSS)

| Component | Budget |
|---|---|
| Bun runtime baseline | 30 MB |
| SQLite page cache (cache_size set to about 8 MB) | 10 MB |
| Webhook queue and diff stream buffers | 10 MB |
| Symbol parser and extraction buffers | 5 MB |
| MCP and HTTP overhead | 10 MB |
| Headroom | 35 MB |

Embeddings are off by default. When enabled, the embedding provider is remote (no local model) to avoid memory growth; indexed decision/checkpoint/architecture/symbol text leaves the service for that provider. Runtime provider failures fall back to FTS and open a 60-second circuit breaker to avoid repeated timeouts; embedding generation is capped per write and batched to bound memory. The operational default is 256 dimensions with cosine distance, with 1536 available as an explicit quality/latency tradeoff. Tree-sitter WASM was evaluated for symbol extraction and rejected for v1: initializing its runtime plus all four required grammars pushed a full HTTP-server process above the strict 100 MB RSS budget in local measurement, while the heuristic parser keeps steady-state RSS near 53-61 MB in the 50k-file benchmark/container smoke.

## 8. Security

- Agent tokens: random 32-byte values shown once; only SHA-256 hashes stored in config.
- Webhook secret from env; signature verified with constant-time compare.
- Repo allowlist enforced before any fetch.
- GitHub App or fine-grained PAT with read-only contents permission for sync.
- No secrets in logs; request bodies are not logged by default.

## 9. Deployment on Vertra Cloud

- Dockerfile based on oven/bun:1-slim, non-root user, HEALTHCHECK on /healthz for container validation. Vertra currently ignores HEALTHCHECK/USER and runs the app unprivileged itself.
- Vertra persistent application disk mounted at /app (DB_PATH=/app/brain.db, BACKUP_DIR=/app/backups). Current Vertra docs do not support a separate /data volume for custom images.
- Single replica (SQLite is single-writer); web publishing uses at least 512 MB memory and injected PORT/HOST.
- Environment: DB_PATH, BACKUP_DIR, GITHUB_WEBHOOK_SECRET, GITHUB_TOKEN, AGENT_TOKEN_HASHES, REPO_ALLOWLIST, ENABLE_EMBEDDINGS, EMBEDDING_API_KEY, EMBEDDING_MODEL, EMBEDDING_DIMENSIONS, EMBEDDING_BASE_URL, EMBEDDING_TIMEOUT_MS, EMBEDDING_BATCH_SIZE, EMBEDDING_MAX_INPUT_CHARS, LOG_LEVEL.
- Public HTTPS endpoint for /mcp, /webhooks/github, /healthz, and /metrics.

## 10. Testing Strategy

- Unit: diff parser, symbol extraction per language, task state machine, lock semantics.
- Integration: SQLite migrations, FTS queries, webhook end-to-end with recorded payloads.
- Contract: MCP tool schemas and sample calls from at least two real clients.
- Load: 100k symbols dataset, measure RSS and p95 latency.

## 11. Observability

- /healthz returns db status, queue depth, last sync time.
- Logs: JSON lines with request id, tool name, duration, and error class.

## 12. Decisions Record

- D1: SQLite over Postgres for v1 (memory, ops simplicity).
- D2: Advisory locks with TTL over hard locks (agents cannot be trusted to release).
- D3: Append-only decisions with supersedes links for auditability.
- D4: Webhooks plus compare API over full clones (bounded disk and memory).

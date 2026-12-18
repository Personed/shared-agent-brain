# Roadmap and Task List: Shared Agent Brain MCP Server

Status key: [ ] todo, [~] in progress, [x] done

## Milestone 0: Foundation (Week 1)

- [x] T0.1 Initialize Bun + TypeScript project, tsconfig, lint and format config
- [x] T0.2 Add config module with zod-validated env parsing
- [x] T0.3 Structured JSON logger and request ids
- [x] T0.4 CI workflow: install, typecheck, test on push and PR
- [x] T0.5 Commit-ready README with local run instructions

## Milestone 1: Storage Layer (Week 1-2)

- [x] T1.1 SQLite client: open with WAL, synchronous=NORMAL, busy_timeout, cache_size
- [x] T1.2 Versioned migrations runner (schema_version table)
- [x] T1.3 Create schema: projects, decisions, checkpoints, locks, tasks, task_events, audit
- [x] T1.4 FTS5 table and triggers or sync routines for search_fts
- [x] T1.5 Single-writer queue plus read connection pool
- [x] T1.6 Backup job (VACUUM INTO, retain 7) and test restore
- [x] T1.7 Repository layer with unit tests against a temp database

## Milestone 2: MCP Server and Core Tools (Week 2-3)

- [x] T2.1 MCP server skeleton on Bun with HTTP streamable transport at /mcp
- [x] T2.2 stdio shim for local clients
- [x] T2.3 Bearer token auth using hashed tokens, with a CLI to generate tokens
- [x] T2.4 Tool: remember_decision (append-only, supersedes support)
- [x] T2.5 Tool: record_checkpoint
- [x] T2.6 Tool: get_active_locks and internal lock acquire, renew, release, expire
- [x] T2.7 Tool: update_task_status with state machine validation and task_events audit
- [x] T2.8 Tool: get_project_context with token budget and rendered markdown
- [x] T2.9 Tool descriptions written for agent consumption (when to call, what it returns)
- [x] T2.10 Contract tests: call each tool via MCP client and assert schema

## Milestone 3: GitHub Sync Engine (Week 3-5)

- [x] T3.1 Webhook endpoint /webhooks/github with X-Hub-Signature-256 verification
- [x] T3.2 Delivery id dedupe in sync_deliveries
- [x] T3.3 Repo allowlist and default-branch filter
- [x] T3.4 Bounded in-process queue with backpressure and 202 response
- [x] T3.5 GitHub REST client: compare endpoint and file contents at sha, with rate-limit handling
- [x] T3.6 Streaming unified diff parser with size and binary caps
- [x] T3.7 Symbol extraction for TypeScript and JavaScript first
- [x] T3.8 Symbol extraction for Rust and Python
- [x] T3.9 Symbol diff: upsert and tombstone per file
- [x] T3.10 Architecture log: path pattern config and writer
- [x] T3.11 Retry with backoff and failed-delivery status
- [x] T3.12 Replay tool for recorded webhook payloads (test fixtures)

## Milestone 4: Search and Semantics (Week 5-6)

- [x] T4.1 FTS5 queries wired into get_project_context
- [x] T4.2 Ranking: recency weighting plus BM25
- [x] T4.3 Optional sqlite-vec table behind ENABLE_EMBEDDINGS flag
- [x] T4.4 Remote embedding provider adapter (no local model)
- [x] T4.5 Benchmark FTS versus hybrid on a 100k symbol dataset

## Milestone 5: Hardening and Memory Budget (Week 6-7)

- [x] T5.1 Load test: 50k files, 100k symbols; record RSS and p95 latency
- [x] T5.2 Tune cache_size, queue limits, and bounded parser/extraction memory
- [x] T5.3 Enforce RSS alarm and log warning above 90 MB
- [x] T5.4 Graceful shutdown with WAL truncate and queue drain
- [x] T5.5 Lock expiry sweep and metrics endpoint
- [x] T5.6 Security review: token storage, webhook verify, log redaction

## Milestone 6: Deployment to Vertra Cloud (Week 7-8)

- [x] T6.1 Dockerfile (oven/bun:1-slim, non-root, HEALTHCHECK)
- [x] T6.2 Vertra Cloud service config with persistent application disk at /app (Vertra does not provide a separate /data volume)
- [ ] T6.3 Secrets configured: webhook secret, GitHub token, agent token hashes, allowlist
- [ ] T6.4 Register GitHub webhook on Personed/shared-agent-brain and allowlisted repos
- [ ] T6.5 Smoke test: push to repo, confirm symbols and architecture log update
- [ ] T6.6 Connect Cursor, Claude, and one other client; verify get_project_context
- [x] T6.7 Runbook: restore from backup, rotate tokens, rebuild index

## Milestone 7: Post-v1 (Backlog)

- [ ] T7.1 Expose acquire_lock and release_lock as MCP tools
- [ ] T7.2 Multi-project dashboard page
- [ ] T7.3 Additional language grammars (Go, Java, C)
- [ ] T7.4 Hard-lock mode opt-in per project

## Open Decisions to Resolve Before Milestone 2

- Allowlisted repos for v1
- Lock TTL default (proposed 30 minutes)
- Transport for TALOS and Grok (HTTP preferred)

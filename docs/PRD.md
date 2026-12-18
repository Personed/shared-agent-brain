# PRD: Shared Agent Brain MCP Server

Owner: Gabriel (GitHub: Personed)
Status: Draft v0.1

## 1. Problem

Developer AI tools (Cursor, Devin, Claude, Grok, TALOS) each keep their own context. Decisions made in one tool are invisible to the others, agents overwrite each other's work, and nobody knows which files or tasks are currently claimed. Context is re-explained on every session.

## 2. Vision

A single, lightweight MCP server that is the shared "second brain" for every agent and tool working on a project. It stores decisions, checkpoints, locks, and tasks, and it keeps itself current by syncing from GitHub.

## 3. Goals

- G1: Any MCP-capable agent can fetch compact, relevant project context in one call.
- G2: Architectural decisions persist and are searchable across agents and sessions.
- G3: Agents can see and claim advisory locks on files, symbols, or tasks to avoid collisions.
- G4: The brain stays in sync with the repository automatically through GitHub webhooks.
- G5: Runs on a small footprint (under 100 MB RAM) and deploys on Vertra Cloud.

## 4. Non-Goals (v1)

- Not a general-purpose vector database or RAG platform over arbitrary documents.
- Not a replacement for GitHub issues, PRs, or code review.
- No multi-tenant SaaS billing or org-level RBAC in v1 (single workspace per deployment).
- No hard (enforced) locks. Locks are advisory.

## 5. Users

- Primary: Gabriel, as the operator of multiple coding agents.
- Secondary: AI agents acting as MCP clients (Cursor, Devin, Claude, Grok, TALOS).

## 6. Functional Requirements

### 6.1 MCP Tools

1. get_project_context(project, scope?, query?, max_tokens?)
   - Returns a compact bundle: project summary, recent decisions, latest checkpoints, active locks, open tasks, and top FTS/semantic matches for the optional query.
   - Respects a token budget (default 2000 tokens) by truncating lowest-ranked items first.
2. remember_decision(project, title, decision, rationale, alternatives?, tags?, refs?)
   - Persists an append-only decision record (ADR-style). Returns a decision id.
   - Decisions are immutable; corrections are new decisions that supersede older ones.
3. record_checkpoint(project, agent, summary, files_touched?, next_steps?, branch?, commit?)
   - Records what an agent did and where it stopped, so the next agent can resume.
4. get_active_locks(project, target?)
   - Lists non-expired advisory locks, optionally filtered by file path, symbol, or task id.
5. update_task_status(project, task_id, status, agent?, note?)
   - Transitions a task among todo, in_progress, blocked, review, done. Taking a task creates a lock.
   - Enforces valid transitions and records an audit entry.

Lock tools (acquire_lock, release_lock) are internal to update_task_status and checkpoint flows in v1; they can be exposed later.

### 6.2 Sync Engine (GitHub Webhooks)

- Receives push events via a signed webhook (HMAC SHA-256 with a shared secret).
- Fetches the diff for the pushed commits and parses it per file (added, modified, removed, renamed).
- Symbol mapping: extracts top-level symbols (functions, classes, types, exports) per changed file and maps them to file paths and commit SHAs.
- Architecture log: when files under configured architecture paths change (for example docs/, ADR files, schema or config files), appends an entry to the architecture log.
- Idempotent: re-delivered webhooks (same delivery id) are ignored.
- Processes asynchronously with a bounded in-process queue so the webhook returns 202 quickly.

### 6.3 Search

- FTS5 full-text search across decisions, checkpoints, architecture log, and symbol names.
- Optional sqlite-vec embeddings for semantic search (feature-flagged; off by default to protect memory).

### 6.4 Auth and Security

- MCP access uses a bearer token per agent (stored hashed).
- Webhook endpoint verifies X-Hub-Signature-256.
- Secrets come from environment variables only.
- Audit log for every write.

## 7. Non-Functional Requirements

- Memory: under 100 MB RSS at steady state with a repo of up to 50k files and 100k symbols.
- Latency: get_project_context p95 under 150 ms without embeddings.
- Durability: SQLite WAL mode, synchronous=NORMAL, daily backup file.
- Availability: single instance acceptable for v1; restart-safe.
- Observability: structured JSON logs, /healthz, and basic metrics (queue depth, sync lag).

## 8. Deployment

- Runtime: Bun, single binary entrypoint.
- Target: Vertra Cloud, one small container with a persistent volume for the SQLite file.
- Config via environment: DB_PATH, GITHUB_WEBHOOK_SECRET, AGENT_TOKENS (hashed), REPO_ALLOWLIST, ENABLE_EMBEDDINGS.

## 9. Success Metrics

- Agents call get_project_context at the start of at least 80% of sessions within 30 days.
- Zero lost decisions (every remember_decision call is retrievable).
- Sync lag under 30 seconds from push to searchable symbols at p95.
- Steady-state RSS under 100 MB.

## 10. Risks

- Advisory locks may be ignored by agents. Mitigation: surface locks in get_project_context and in tool descriptions.
- Large diffs can blow memory. Mitigation: streaming diff parse, file size caps, and skipping binary or generated files.
- Symbol extraction is language-specific. Mitigation: start with TypeScript, JavaScript, Rust, and Python using lightweight parsers; fall back to file-level indexing.
- sqlite-vec on constrained hosts. Mitigation: feature flag and fallback to FTS only.

## 11. Open Questions

- Which repos are in the allowlist for v1?
- Should locks auto-expire (proposed default: 30 minutes, renewable)?
- Do TALOS and Grok connect via stdio or HTTP MCP transport? (Plan: HTTP streamable transport, stdio shim for local clients.)

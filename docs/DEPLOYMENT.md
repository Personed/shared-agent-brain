# Deployment and Operations Runbook

Target platform: Vertra Cloud, one container, SQLite on the persistent application disk.

## Platform facts that matter

Current Vertra Cloud documentation differs from the original architecture draft:

- `/app` is the only persistent disk for an application. Do not use `/data`; there is no separate volume setting for custom images.
- Web applications listen on `0.0.0.0` and the `PORT` variable injected by Vertra (normally `80`).
- Web publishing requires at least 512 MB memory.
- Custom Docker images require a Vertra plan with image support. If unavailable, the Bun source runtime can use `vertracloud.config` as a fallback.
- Vertra ignores Dockerfile `HEALTHCHECK` and `USER`, but both are kept for local/container validation; the platform itself runs applications unprivileged.

## Required secrets and environment

Generate agent tokens locally and store only the hashes in Vertra:

```bash
bun run token:generate
```

Set these application variables in Vertra:

```bash
DB_PATH=/app/brain.db
BACKUP_DIR=/app/backups
LOG_LEVEL=info
GITHUB_WEBHOOK_SECRET=<random-32-byte-secret>
GITHUB_TOKEN=<fine-grained PAT or GitHub App token with contents:read>
AGENT_TOKEN_HASHES=<comma-separated-sha256-token-hashes>
REPO_ALLOWLIST=Personed/shared-agent-brain
ENABLE_EMBEDDINGS=false
# Required only when ENABLE_EMBEDDINGS=true:
EMBEDDING_API_KEY=<openai-compatible-embedding-key>
EMBEDDING_MODEL=text-embedding-3-small
EMBEDDING_DIMENSIONS=256
EMBEDDING_BASE_URL=https://api.openai.com/v1
EMBEDDING_TIMEOUT_MS=10000
EMBEDDING_BATCH_SIZE=32
EMBEDDING_MAX_INPUT_CHARS=8192
```

Do not set `PORT` or `HOST` manually; Vertra reserves and injects them. Do not commit real secrets. Startup fails closed when `ENABLE_EMBEDDINGS=true` without `EMBEDDING_API_KEY`.

Embeddings are optional and remain off by default. When enabled, titles/bodies of indexed decisions, checkpoints, architecture entries, and symbol metadata are sent to the configured remote embedding provider; use a provider/model approved for that repository content. Runtime provider failures are logged without response bodies and the service falls back to FTS rather than breaking writes or `get_project_context`; after a failure, a simple circuit breaker skips new provider calls for 60 seconds before trying again. Embedding generation is capped at 256 inputs per write operation (including symbols within one file) and batched (default 32 inputs/request) to bound memory and provider latency. `search_vec` uses cosine distance. `EMBEDDING_DIMENSIONS` and the vector metric are fixed for a database once `search_vec` is created; changing either requires recreating the vector index. The default `256` keeps the deployment lightweight in storage and query latency; use `1536` only as an explicit quality-oriented choice after accepting the larger vector database and slower search.

## Security review outcomes

- MCP bearer tokens are random 32-byte values shown once by `token:generate`; only SHA-256 hashes are configured, and comparisons use constant-time equality.
- GitHub webhook signatures are HMAC-SHA256 over the exact raw body and compared in constant time. Repository allowlisting is fail-closed: an empty `REPO_ALLOWLIST` ignores every push.
- Use a fine-grained GitHub token or GitHub App credential with read-only contents permission only; the service never writes to GitHub.
- Logs are structured JSON and redact keys containing `secret`, `token`, `password`, `authorization`, or `api_key`; webhook and MCP request bodies are not logged. Upstream embedding errors intentionally exclude response bodies.
- `/healthz` and `/metrics` are public by design for platform checks. Metrics expose counters, memory, queue depth, and lag only—never token values, file contents, decisions, or symbols. Restrict them at the platform/proxy layer if even operational metadata must be private.
- SQLite backups contain the same sensitive project memory as the primary database; protect Vertra file access and downloaded backups accordingly.

## Deploy with a custom Docker image

1. In Vertra Cloud, open **Docker images → Create image**.
2. Select the GitHub repository `Personed/shared-agent-brain`, branch `main`.
3. Confirm the root `Dockerfile` findings and start the build.
4. After the image build succeeds, choose **Create app from image**.
5. Configure:
   - memory: `512` MB or higher;
   - web publishing: enabled;
   - port: `80`;
   - subdomain: the desired public name;
   - environment variables listed above.
6. Start the application and verify `https://<subdomain>.vertraweb.app/healthz` returns `200`.

The Dockerfile intentionally uses `/srv/shared-agent-brain` for application code because Vertra mounts persistent storage over `/app`.

## Fallback Bun source deploy

If custom images are unavailable on the plan, upload the repository as a Bun application. `vertracloud.config` pre-fills the main settings: Bun runtime, `512` MB memory, `src/index.ts`, and `bun run start`. Use the same environment variables and persistent `/app` paths.

## Register GitHub webhooks

For each repository in `REPO_ALLOWLIST`:

1. Open **Settings → Webhooks → Add webhook** in GitHub.
2. Payload URL: `https://<subdomain>.vertraweb.app/webhooks/github`.
3. Content type: `application/json`.
4. Secret: the exact `GITHUB_WEBHOOK_SECRET` configured in Vertra.
5. Events: select only **push**.
6. Save and send the test event. A non-push test event can return `202 ignored`; a real push should return `202 queued`.

Invalid signatures must return `401`; missing GitHub headers must return `400`; queue overload returns `503` so GitHub retries later.

## Smoke test after deploy

1. `GET /healthz` returns `{"status":"ok","service":"shared-agent-brain"}`.
2. `GET /metrics` returns RSS, sync queue depth, delivery counts, sync lag, and lock counts.
3. Push a commit to an allowlisted repository's default branch.
4. Within about 30 seconds, `/metrics` should show no growing queued/processing backlog and no new failed deliveries.
5. Call `get_project_context` through `POST /mcp` using a bearer token whose SHA-256 hash is configured; query a symbol or decision introduced by the push.

## Restore from backup

The service writes SQLite backups under `/app/backups` and keeps seven copies.

1. Download the newest `brain-*.db` backup from the Vertra Files tab or use the latest platform snapshot.
2. Stop the application.
3. Replace `/app/brain.db` with the backup file. Remove stale `/app/brain.db-wal` and `/app/brain.db-shm` if present.
4. Start the application.
5. Verify `/healthz`, `/metrics`, and a representative `get_project_context` call.

For offline verification before restore:

```bash
bun -e 'import { Database } from "bun:sqlite"; const db=new Database(process.argv[1],{readonly:true}); console.log(db.query("PRAGMA integrity_check").get()); db.close()' /path/to/backup.db
```

## Rotate agent tokens

1. Generate a replacement token with `bun run token:generate`.
2. Add the new SHA-256 hash to `AGENT_TOKEN_HASHES` while keeping the old hash temporarily.
3. Restart the application and update every MCP client to the new plaintext token.
4. Remove the old hash from `AGENT_TOKEN_HASHES` and restart again.
5. Verify an old token now receives `401` and the new token can call `get_project_context`.

## Rotate the GitHub webhook secret

1. Generate a new random secret.
2. Update `GITHUB_WEBHOOK_SECRET` in Vertra and restart the application.
3. Immediately update every GitHub webhook with the same secret.
4. Keep a maintenance window: pushes between the application restart and webhook update are expected to fail signature verification and can be redelivered from GitHub.

## Rebuild or repair the search index

1. Take a backup first.
2. For recent missed pushes, redeliver them from GitHub's webhook delivery history; delivery IDs are deduplicated safely.
3. For a full snapshot rebuild of one repository, resolve the current default-branch commit SHA and run the reindex utility against a copy of the database or a one-off console:

```bash
GITHUB_TOKEN=<token> DB_PATH=/app/brain.db bun run reindex Personed/shared-agent-brain <head-commit-sha>
```

The reindexer uses the GitHub tree API, skips generated/binary/oversized files, replaces symbols per current file, tombstones files no longer present, and records the indexed commit. It is idempotent, but it can make many contents API calls on large repositories; run it during low traffic and watch `/metrics` plus GitHub rate limits. Very large repositories whose tree response is truncated are refused rather than partially reindexed.
4. For incremental repair from a known base commit, a recorded or synthetic push payload can be replayed:

```bash
GITHUB_TOKEN=<token> bun run src/sync/replay.ts push-payload.json <delivery-id>
```

The payload must include `ref`, `before`, `after`, and `repository.full_name`/`default_branch`. If the index damage cannot be covered by snapshot reindex or replay, restore the newest good backup instead, then redeliver later pushes.

## Client connection

Remote MCP clients should use the streamable HTTP endpoint:

```text
https://<subdomain>.vertraweb.app/mcp
Authorization: Bearer <plaintext-agent-token>
```

The stdio shim (`bun run stdio`) is for local development against a local database; it is not a remote transport bridge.

# Shared Agent Brain

A lightweight MCP server (Bun + SQLite WAL + FTS5, optional sqlite-vec) that acts as a shared second brain for AI agents and tools such as Cursor, Devin, Claude, Grok, and TALOS.

## Local development

Requirements: Bun 1.x.

```bash
bun install
cp .env.example .env  # optional; safe defaults are built in
bun run dev
```

Validation:

```bash
bun test           # unit and integration tests
bun run typecheck  # TypeScript strict mode
bun run check      # Biome lint, formatting, and import organization
```

## Tools

- get_project_context: compact project bundle within a token budget
- remember_decision: append-only architecture decisions
- record_checkpoint: where an agent stopped and what is next
- get_active_locks: advisory locks on files, symbols, or tasks
- update_task_status: task state transitions with audit

## Sync

GitHub push webhooks trigger diff parsing, symbol mapping, and architecture log updates.

## Docs

- Project site: https://personed.github.io/shared-agent-brain/
- docs/PRD.md: product requirements
- docs/ARCHITECTURE.md: architecture spec
- docs/TASKS.md: roadmap and task list
- docs/DEPLOYMENT.md: Vertra deploy, smoke test, backup/restore, rotation, and reindex runbook

## Status

Milestones 0-5 are implemented: foundation, storage, MCP core tools, GitHub sync, search contracts/benchmarks, and production hardening. Vertra deployment artifacts and the operations runbook are included; account-side secrets, webhook registration, production smoke, and client connection remain operator steps documented in docs/DEPLOYMENT.md.

Generate an agent token and configure only its hash in `AGENT_TOKEN_HASHES`:

```bash
bun run token:generate
```

For local MCP clients that require stdio, use:

```bash
bun run stdio
```

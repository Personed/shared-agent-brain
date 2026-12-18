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

- docs/PRD.md: product requirements
- docs/ARCHITECTURE.md: architecture spec
- docs/TASKS.md: roadmap and task list

## Status

Milestones 0-3 are implemented: foundation, storage, MCP core tools, and GitHub sync. Production hardening and deployment artifacts are next.

Generate an agent token and configure only its hash in `AGENT_TOKEN_HASHES`:

```bash
bun run token:generate
```

For local MCP clients that require stdio, use:

```bash
bun run stdio
```

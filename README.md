# Shared Agent Brain

A lightweight MCP server (Bun + SQLite WAL + FTS5, optional sqlite-vec) that acts as a shared second brain for AI agents and tools such as Cursor, Devin, Claude, Grok, and TALOS.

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

Planning. Milestone 0 has not started.

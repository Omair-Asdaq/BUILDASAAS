# ADR 0004 — Postgres + pgvector for memory

- Status: accepted
- Date: 2026-09-28

## Context
The system needs persistent architectural and product memory: relational truth, semantic
recall, decision history, and an auditable event log.

## Decision
Use Postgres as the system of record, pgvector for semantic recall over artifacts and
decisions, an append-only hash-chained event log, and an ADR store. Large artifacts live
in object storage and are referenced by hash.

## Consequences
- One transactional store for truth plus vector recall.
- Reproducible rankings via versioned rubrics and recorded weights.
- Hash-chained log gives tamper evidence.
- Trade-off: pgvector is less scalable than a dedicated vector DB at extreme scale; can
  migrate behind the same interface if needed.

## Alternatives considered
- Dedicated vector DB + relational DB: more moving parts.
- Document store only: weaker transactional guarantees for governance data.

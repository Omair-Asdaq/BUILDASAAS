# ADR 0003 — BYOK multi-provider ModelGateway

- Status: accepted
- Date: 2026-09-28

## Context
Agents need LLM access. We must avoid vendor lock-in, control cost, and let users bring
their own keys.

## Decision
Build an internal `ModelGateway` abstraction over multiple providers (Anthropic, OpenAI,
Google, local/Ollama) with BYOK credentials, routing by model tier, fallback chains,
response caching, and a per-call cost ledger.

## Consequences
- Provider independence; forced-failure fallback keeps runs alive.
- Centralized budget enforcement and cost visibility.
- Tier abstraction (L/M/S) decouples stages from concrete models.
- Trade-off: must maintain adapters and normalize provider quirks.

## Alternatives considered
- Single-provider direct SDK: simpler, but locked in and no fallback.
- Off-the-shelf gateway/proxy only: useful, but insufficient budget/lease policy control;
  can be adopted behind the same interface later.

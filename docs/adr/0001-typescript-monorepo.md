# ADR 0001 — TypeScript monorepo

- Status: accepted
- Date: 2026-09-28

## Context
The platform spans orchestration, agent runtime, tooling, and generated SaaS backends.
We need one coherent toolchain and a large BYOK LLM SDK ecosystem.

## Decision
Use TypeScript on Node.js in a pnpm + Turborepo monorepo.

## Consequences
- One language across orchestrator, agents, tooling, and generated backends.
- Shared types end-to-end; strong lint/type checks gate quality.
- Native access to Temporal, provider SDKs, and browser automation.
- Trade-off: generated products in other languages must integrate via adapters.

## Alternatives considered
- Polyglot (Python orchestration + TS frontend): more flexible, heavier ops.
- Python monorepo: strong data tooling, weaker frontend/agent SDK story.

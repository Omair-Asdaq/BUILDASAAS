# ADR 0006 — One git repository per generated product

- Status: accepted
- Date: 2026-09-28

## Context
The system produces multiple independent SaaS products. They need isolated version
control, CI, releases, and lifecycle.

## Decision
Each selected concept emits its own git repository, with its own CI and deploy manifest.
Deployment targets sit behind a pluggable adapter (local/staging first).

## Consequences
- Clean isolation of code, secrets, budgets, and releases per product.
- Independent lifecycles and portfolio decisions (expand/reprice/sunset).
- Trade-off: cross-product shared code must be handled deliberately (template or package).

## Alternatives considered
- Monorepo of all products: simpler sharing, weaker isolation and lifecycle independence.
- In-place generation without repos: no version history or audit trail.

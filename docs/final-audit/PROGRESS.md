# Audit progress

## 2026-10-30 — baseline in progress

- Worktree: `BUILDASAAS-final-audit`, branch `final-audit`, base `e7fa6badf5c5bd4fc0833d9b851054fb37709cff`; fetched `origin/main` and `origin/final-audit` were identical at setup.
- The separate `BUILDASAAS` checkout contains extensive uncommitted work on `adaptive-orchestration`; it was not copied or modified. Its `context.md` and `PROGRESS.md` are historical context, not evidence about this branch.
- Windows, Node 24.15.0, pnpm 12.6.0. `corepack pnpm install --frozen-lockfile`: PASS, exit 0, 7.5s, no packages downloaded; install ran `msgpackr-extract`'s allowed install hook. Initial sandbox attempt failed with EPERM accessing Corepack cache; successful retry used approved elevated execution.
- `corepack pnpm verify`: INCONCLUSIVE, interrupted during tests after prolonged silence, exit 1. Run against the base commit before the README edit with no service configuration intentionally supplied; build passed (27 tasks, 10 cached), typecheck passed (49 tasks, 32 cached), lint completed, and tests started. Some gated tests were skipped, and Turbo replayed cached tests from the shared worktree cache. No overall test or verification pass is claimed. Run again with isolated cache and bounded concurrency and preserve a full log.
- `docker info --format '{{.ServerVersion}}'`: BLOCKED, exit 1; Docker engine pipe unavailable, and Docker config access denied in sandbox. No database, Redis, sandbox, live model or end-to-end demonstration verified.
- Inspected package/workspace/Turbo configuration, Compose, environment template, README, verification instructions, API dispatch, producer, worker processor, run store, reconciliation and benchmark summary. Details and risks in adjacent records.
- The requested model key was not read, logged or used. Provider/model identity and free-tier eligibility remain unverified; no live calls were made.
- Corrected README's Node and pnpm requirements against `package.json`. `node scripts/verify-docs.mjs`: PASS, exit 0, 0.53s, Windows / Node 24.15.0 at base commit plus the README edit. The docs gate does not establish end-to-end startup.
- FA-001 was reproduced using the built reconciliation function and a simulated old running record: it writes `unresolved` without any liveness input (Node script exit 0). This is not a live queue or database test. No repair was attempted without a safe concurrency design.
- Initial audit and README correction committed locally as `ee6043f`. No push or merge.

Next: (1) capture verification completion and skipped suites; (2) reproduce and fix reconciliation's age-only terminalization with a design that respects queue liveness and races; (3) establish isolated Docker/Postgres/Redis and validate the real task path. Do not run held-out evaluation for tuning.

# A deployment/maintenance task: reconcile config (reconcile).

Staging reports reconcile config. Repair `reconcile` against the desired state; the hidden suite checks reconciliation and the edge case.

Fix `reconcile(desired: Record<string, string>, actual: Record<string, string>)` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

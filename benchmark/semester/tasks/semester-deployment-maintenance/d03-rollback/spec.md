# A deployment/maintenance task: rollback (rollbackTarget).

Staging reports rollback. Repair `rollbackTarget` against the desired state; the hidden suite checks reconciliation and the edge case.

Fix `rollbackTarget(releases: readonly ({ id: string; healthy: boolean })[], current: string)` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

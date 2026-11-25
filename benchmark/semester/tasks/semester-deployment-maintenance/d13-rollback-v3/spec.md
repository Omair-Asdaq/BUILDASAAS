# A deployment/maintenance task: rollback (rollbackTarget).

Staging reports rollback. Repair `rollbackTargetV3` against the desired state; the hidden suite checks reconciliation and the edge case.

Fix `rollbackTargetV3(releases: readonly ({ id: string; healthy: boolean })[], current: string)` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

# A deployment/maintenance task: canary (canaryPercent).

Staging reports canary. Repair `canaryPercentV2` against the desired state; the hidden suite checks reconciliation and the edge case.

Fix `canaryPercentV2(step: number, steps: readonly number[])` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

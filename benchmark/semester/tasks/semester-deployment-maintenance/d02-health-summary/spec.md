# A deployment/maintenance task: health summary (healthSummary).

Staging reports health summary. Repair `healthSummary` against the desired state; the hidden suite checks reconciliation and the edge case.

Fix `healthSummary(probes: readonly ({ name: string; ok: boolean })[], required: readonly string[])` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

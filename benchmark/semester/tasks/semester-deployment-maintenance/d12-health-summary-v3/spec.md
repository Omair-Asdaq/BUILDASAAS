# A deployment/maintenance task: health summary (healthSummary).

Staging reports health summary. Repair `healthSummaryV3` against the desired state; the hidden suite checks reconciliation and the edge case.

Fix `healthSummaryV3(probes: readonly ({ name: string; ok: boolean })[], required: readonly string[])` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

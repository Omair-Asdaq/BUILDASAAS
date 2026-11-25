# A deployment/maintenance task: drift report (driftReport).

Staging reports drift report. Repair `driftReportV2` against the desired state; the hidden suite checks reconciliation and the edge case.

Fix `driftReportV2(desired: Record<string, unknown>, actual: Record<string, unknown>)` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

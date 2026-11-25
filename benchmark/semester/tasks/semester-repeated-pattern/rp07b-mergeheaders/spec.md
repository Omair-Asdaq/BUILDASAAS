# Repeated-pattern pair 7, surface b: a merge drops nested keys.

The same failure family appears on a second surface: a merge drops nested keys. Repair `mergeHeaders`.

Fix `mergeHeaders(base: Record<string, string>, override: Record<string, string>)` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

# Repeated-pattern pair 9, surface a: deduplication reorders the input.

The same failure family appears on a second surface: deduplication reorders the input. Repair `uniqueIds`.

Fix `uniqueIds(ids: readonly string[])` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

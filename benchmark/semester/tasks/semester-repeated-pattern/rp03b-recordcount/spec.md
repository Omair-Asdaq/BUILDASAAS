# Repeated-pattern pair 3, surface b: an accumulator default is shared across calls.

The same failure family appears on a second surface: an accumulator default is shared across calls. Repair `recordCount`.

Fix `recordCount(key: string, counts: Record<string, number> = sharedCounts)` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

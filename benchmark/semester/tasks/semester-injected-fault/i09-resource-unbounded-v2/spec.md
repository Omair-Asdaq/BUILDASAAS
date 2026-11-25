# An injected resource unbounded fault in working code; the hidden suite catches it.

A benign resource unbounded fault was seeded in `evictV2`. Find it from the behaviour and repair it; the rest of the module is correct.

Fix `evictV2(entries: readonly ({ id: string; age: number })[], limit: number)` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

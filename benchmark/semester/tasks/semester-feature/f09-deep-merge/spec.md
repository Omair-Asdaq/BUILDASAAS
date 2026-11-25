# An authored feature spec: deep-merge (deepMerge), hidden acceptance.

The current `deepMerge` is a naive stand-in and does not meet the specification. Implement it: deep-merge.

Fix `deepMerge(base: Record<string, unknown>, override: Record<string, unknown>)` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

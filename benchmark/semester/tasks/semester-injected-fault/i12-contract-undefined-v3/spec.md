# An injected contract undefined fault in working code; the hidden suite catches it.

A benign contract undefined fault was seeded in `formatNameV3`. Find it from the behaviour and repair it; the rest of the module is correct.

Fix `formatNameV3(input: { first: string; last?: string })` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

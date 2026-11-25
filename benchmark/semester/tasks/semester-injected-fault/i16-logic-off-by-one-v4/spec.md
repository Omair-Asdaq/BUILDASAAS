# An injected logic off by one fault in working code; the hidden suite catches it.

A benign logic off by one fault was seeded in `summariseV4`. Find it from the behaviour and repair it; the rest of the module is correct.

Fix `summariseV4(values: readonly number[], limit: number)` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

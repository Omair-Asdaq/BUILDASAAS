# An injected observability missing fault in working code; the hidden suite catches it.

A benign observability missing fault was seeded in `summariseWithLog`. Find it from the behaviour and repair it; the rest of the module is correct.

Fix `summariseWithLog(values: readonly number[])` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

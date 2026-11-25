# Repeated-pattern pair 1, surface a: a falsy value is dropped while building a payload.

The same failure family appears on a second surface: a falsy value is dropped while building a payload. Repair `buildQuery`.

Fix `buildQuery(entries: readonly [string, unknown][])` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

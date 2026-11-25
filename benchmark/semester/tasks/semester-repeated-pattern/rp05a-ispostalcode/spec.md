# Repeated-pattern pair 5, surface a: a validator accepts a prefix.

The same failure family appears on a second surface: a validator accepts a prefix. Repair `isPostalCode`.

Fix `isPostalCode(value: string)` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

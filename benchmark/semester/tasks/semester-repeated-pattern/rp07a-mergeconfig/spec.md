# Repeated-pattern pair 7, surface a: a merge drops nested keys.

The same failure family appears on a second surface: a merge drops nested keys. Repair `mergeConfig`.

Fix `mergeConfig(base: Record<string, unknown>, override: Record<string, unknown>)` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

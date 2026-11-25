# Repeated-pattern pair 8, surface b: a retry budget runs one attempt short.

The same failure family appears on a second surface: a retry budget runs one attempt short. Repair `backoffSteps`.

Fix `backoffSteps(maxRetries: number)` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

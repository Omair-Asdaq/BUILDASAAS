# An authored feature spec: flag (isEnabled), hidden acceptance.

The current `isEnabled` is a naive stand-in and does not meet the specification. Implement it: flag.

Fix `isEnabled(userId: string, percent: number)` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

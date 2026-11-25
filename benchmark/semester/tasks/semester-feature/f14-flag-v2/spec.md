# An authored feature spec: flag (isEnabled), hidden acceptance.

The current `isEnabledV2` is a naive stand-in and does not meet the specification. Implement it: flag.

Fix `isEnabledV2(userId: string, percent: number)` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

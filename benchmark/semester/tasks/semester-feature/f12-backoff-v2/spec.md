# An authored feature spec: backoff (retryDelay), hidden acceptance.

The current `retryDelayV2` is a naive stand-in and does not meet the specification. Implement it: backoff.

Fix `retryDelayV2(attempt: number)` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

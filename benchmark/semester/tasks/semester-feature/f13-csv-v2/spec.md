# An authored feature spec: csv (toCsv), hidden acceptance.

The current `toCsvV2` is a naive stand-in and does not meet the specification. Implement it: csv.

Fix `toCsvV2(rows: readonly (readonly string[])[])` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

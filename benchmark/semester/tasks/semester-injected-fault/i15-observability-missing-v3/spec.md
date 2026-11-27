# An injected observability missing fault in working code; the hidden suite catches it.

A benign observability missing fault was seeded in `summariseWithLogV3`: it returns an empty log. The
summary must emit exactly one aggregate audit entry, `summarised <n> value(s)`, where `<n>` is the
number of values summarised (three values produce `summarised 3 value(s)`), and no per-value lines.
The rest of the module is correct.

Fix `summariseWithLogV3(values: readonly number[])` in `src/index.ts`. Keep the exported signature.

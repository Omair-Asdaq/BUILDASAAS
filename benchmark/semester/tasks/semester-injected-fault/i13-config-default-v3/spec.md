# An injected config default fault in working code; the hidden suite catches it.

A benign config default fault was seeded in `resolvePortV3`. Find it from the behaviour and repair it; the rest of the module is correct.

Fix `resolvePortV3(options: { port?: number })` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

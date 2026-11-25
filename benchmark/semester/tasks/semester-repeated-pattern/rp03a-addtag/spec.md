# Repeated-pattern pair 3, surface a: an accumulator default is shared across calls.

The same failure family appears on a second surface: an accumulator default is shared across calls. Repair `addTag`.

Fix `addTag(tag: string, tags: string[] = sharedTags)` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

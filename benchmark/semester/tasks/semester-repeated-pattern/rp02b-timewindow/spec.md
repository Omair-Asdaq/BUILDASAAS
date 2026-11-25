# Repeated-pattern pair 2, surface b: an inclusive window drops its boundary.

The same failure family appears on a second surface: an inclusive window drops its boundary. Repair `timeWindow`.

Fix `timeWindow(stamps: readonly number[], start: number, width: number)` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.

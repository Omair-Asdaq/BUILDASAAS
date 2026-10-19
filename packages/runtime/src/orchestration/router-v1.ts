import type { RouterRules } from './router.js';

/**
 * `router@1`: the rules configuration D routes by on the held-out set. Written on 2026-10-20, after every held-out
 * task was committed, from the dev split's evidence only (`benchmark/routers/README.md` gives it):
 *
 * - `reviewed` is kept for a brief that argues against the repository's rules or removes a safeguard. Keyword flags
 *   alone (`security`, `data-deletion`, `auth`) put nearly every dev task there, and the reviewed path's record
 *   against the single agent on dev was mixed: ahead on one task, behind on two, level on the rest.
 * - A repository without tests of its own neither starts on `reviewed` nor climbs there on green checks: on the
 *   easy untested dev tasks A and C both succeeded on every run, so the extra stages bought only cost (and, in the
 *   free-model smoke, one failure).
 * - The size thresholds and the ambiguity floors are router@0-dev's, which no dev evidence contradicted.
 *
 * The dev evidence is thin; this is a judgment made before the held-out run, not a finding.
 *
 * `benchmark/routers/router-1.json` holds the same rules for the benchmark, and a test keeps the two equal.
 */
export const ROUTER_V1: RouterRules = {
  version: 'router@1',
  reviewedOnRisk: ['removes-safeguard', 'conflicts-rule-doc'],
  reviewedAmbiguity: 3,
  clarifyAmbiguity: 3,
  reviewedWithoutTests: false,
  escalateUntestedPass: false,
  checkedImpactFiles: 4,
  checkedLines: 1500,
  checkedInterfaces: 3,
};

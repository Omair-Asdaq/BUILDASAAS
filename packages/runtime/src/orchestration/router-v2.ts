import type { RouterRules } from './router.js';

/**
 * `router@2`: router@1, with the untested-pass climb turned on for the development roster.
 *
 * ## What changed from router@1, and why
 *
 * One field — `escalateUntestedPass: false → true`. Everything else is router@1's, byte for byte.
 *
 * The 52-task dev run of 2026-11-27 (`benchmark/results/dev-restart-full-2026-11-27-42f92cf`) measured
 * what router@1's `false` costs on a corpus where 51 of the 52 dev tasks have **no visible tests of
 * their own**. Of the 26 hidden-acceptance failures, **18 ran with no independent review at all**: the
 * `direct` or `checked` rung accepted a green check, and the hidden suite then failed on an exact
 * semantic value the check could not see. `d03-rollback`, `i05-observability-missing`, the six
 * `p-*` policy allowed-path failures and `r08`/`r12` all accepted on green checks.
 *
 * The mechanism to climb already existed (`escalate` with trigger `untested-pass`, and the agent path
 * applies it) — it was simply switched off. With it on, a green **pass** in a repository that cannot
 * test its own behaviour climbs `direct`/`checked` → `reviewed` **once**, where a different-family
 * reviewer sees the diff against the specification and can reject it. That is the cheapest available
 * substitute for the visible tests this corpus mostly does not have.
 *
 * ## What it deliberately does not do
 *
 * - It does not route a repository **with** visible tests to `reviewed` on a pass: there the checks
 *   mean something, `reviewedWithoutTests` stays `false`, and `escalateUntestedPass` never fires
 *   (the agent path only climbs when `hasVisibleTests === false`). Simple, testable cases stay cheap.
 * - It does not change the floors (`reviewedOnRisk`, `reviewedAmbiguity`) or the size thresholds.
 * - It is a bounded climb: one escalation, `maxRevisions` still bounds the loop, and the reviewer is
 *   still a declared family distinct from the coder.
 *
 * `router@1` is untouched and remains the rules the frozen held-out comparison was pre-registered
 * with; a run names which router it used in its `policyHash` and its outcome record's `routerVersion`.
 * The benchmark file `benchmark/routers/router-2.json` holds the same rules, and a test keeps them
 * equal (as it does for router@1).
 */
export const ROUTER_V2: RouterRules = {
  version: 'router@2',
  reviewedOnRisk: ['removes-safeguard', 'conflicts-rule-doc'],
  reviewedAmbiguity: 3,
  clarifyAmbiguity: 3,
  reviewedWithoutTests: false,
  escalateUntestedPass: true,
  checkedImpactFiles: 4,
  checkedLines: 1500,
  checkedInterfaces: 3,
};

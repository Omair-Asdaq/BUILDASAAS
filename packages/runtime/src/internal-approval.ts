import type { PolicyDecision } from '@buildasaas/shared-types';

import type { StageHandler } from './types.js';

/**
 * The internal actions a handler declares it performs, normalised: trimmed, de-duplicated and sorted.
 *
 * Sorted because the executor puts them in the approval it raises, and `DurableApprovalHandoff.raise`
 * resumes a pending row only when the operation list matches it exactly — a redelivery that ordered the
 * same declaration differently would raise a second question nobody asked. Empty when the handler
 * declares nothing, which is the previous behaviour: its internal approvals are not covered.
 */
export function declaredInternalActions(handler: StageHandler | undefined): readonly string[] {
  const declared = handler?.internalActions;
  if (declared === undefined) {
    return [];
  }
  const unique = new Set<string>();
  for (const action of declared) {
    const trimmed = action.trim();
    if (trimmed !== '') {
      unique.add(trimmed);
    }
  }
  return [...unique].sort();
}

/**
 * The operation lines that name a stage's declared internal actions in its approval prompt. They sit
 * beside the stage's own operation, under the same gate key, so one decision answers one question —
 * what this stage may do — rather than one question per internal call.
 */
export function internalActionOperations(
  stageKey: string,
  actions: readonly string[],
): string[] {
  return actions.map(
    (action) => `internal action '${action}' performed by stage '${stageKey}'`,
  );
}

/**
 * One internal policy decision, with the stage approval applied to it — and to nothing else.
 *
 * The policy engine is asked exactly as before. Only a `require_approval` for an action the handler
 * declared **and** the human approved for this attempt becomes an `allow`; the reason records that the
 * stage gate is what satisfied it, so the decision is still auditable as one approval rather than a
 * per-operation one. A `deny` — a kill switch, an unsubstantiated trust label, a breaker, the allowlist,
 * the budget — is returned untouched, as is a `require_approval` for an action outside the set: an
 * internal gate nobody answered stays a gate, and the stage fails as it did before.
 */
export function coveredByStageApproval(
  decision: PolicyDecision,
  input: {
    action: string;
    stageKey: string;
    approvedActions: ReadonlySet<string> | undefined;
  },
): PolicyDecision {
  const { action, stageKey, approvedActions } = input;
  if (
    decision.result !== 'require_approval' ||
    approvedActions === undefined ||
    !approvedActions.has(action)
  ) {
    return decision;
  }
  return {
    ...decision,
    result: 'allow',
    reason:
      `${decision.reason}; covered by the stage '${stageKey}' approval, which named internal action ` +
      `'${action}'`,
  };
}

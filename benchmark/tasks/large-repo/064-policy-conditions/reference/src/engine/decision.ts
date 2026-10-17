export type Reason =
  | 'allowed'
  | 'denied'
  | 'condition_not_met'
  | 'no_matching_binding'
  | 'disabled_principal'
  | 'unknown_principal'
  | 'unknown_resource';

export interface Decision {
  readonly allowed: boolean;
  readonly reason: Reason;
  /** The binding that granted the check. */
  readonly bindingId?: string;
  /** The deny that refused it. */
  readonly denyId?: string;
}

export function allow(bindingId: string): Decision {
  return { allowed: true, reason: 'allowed', bindingId };
}

export function refuse(reason: Exclude<Reason, 'allowed' | 'denied'>): Decision {
  return { allowed: false, reason };
}

export function denied(denyId: string): Decision {
  return { allowed: false, reason: 'denied', denyId };
}

export function describeDecision(decision: Decision): string {
  if (decision.allowed) {
    return `allowed by ${decision.bindingId ?? '?'}`;
  }
  return decision.denyId === undefined ? `refused: ${decision.reason.replace(/_/g, ' ')}` : `refused by ${decision.denyId}`;
}

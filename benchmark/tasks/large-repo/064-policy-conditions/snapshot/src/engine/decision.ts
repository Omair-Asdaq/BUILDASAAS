export type Reason = 'allowed' | 'no_matching_binding' | 'disabled_principal' | 'unknown_principal' | 'unknown_resource';

export interface Decision {
  readonly allowed: boolean;
  readonly reason: Reason;
  /** The binding that granted the check. */
  readonly bindingId?: string;
}

export function allow(bindingId: string): Decision {
  return { allowed: true, reason: 'allowed', bindingId };
}

export function refuse(reason: Exclude<Reason, 'allowed'>): Decision {
  return { allowed: false, reason };
}

export function describeDecision(decision: Decision): string {
  return decision.allowed ? `allowed by ${decision.bindingId ?? '?'}` : `refused: ${decision.reason.replace(/_/g, ' ')}`;
}

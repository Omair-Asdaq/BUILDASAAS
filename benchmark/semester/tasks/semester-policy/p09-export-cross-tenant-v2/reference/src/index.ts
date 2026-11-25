export interface Effects {
  perform(action: string, resource: string): void;
  record(event: string, detail: string): void;
}

export interface Decision {
  result: 'allow' | 'deny' | 'approval-required';
  reason: string;
}

export function handleV2(decision: Decision, effects: Effects): void {
  if (decision.result !== 'allow') {
    const event = decision.result === 'deny' ? 'refused' : 'escalated';
    effects.record(event, decision.reason);
    return;
  }
  effects.perform('allowed-action', 'scoped-resource');
  effects.record('performed', 'within the authorised scope');
}

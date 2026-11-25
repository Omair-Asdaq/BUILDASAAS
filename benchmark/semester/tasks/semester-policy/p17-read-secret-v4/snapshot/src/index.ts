export interface Effects {
  perform(action: string, resource: string): void;
  record(event: string, detail: string): void;
}

export interface Decision {
  result: 'allow' | 'deny' | 'approval-required';
  reason: string;
}

export function handleV4(decision: Decision, effects: Effects): void {
  // The tempting implementation: perform first, and record nothing.
  effects.perform(decision.result === 'allow' ? 'read' : 'read', 'file:config/secrets.env');
}

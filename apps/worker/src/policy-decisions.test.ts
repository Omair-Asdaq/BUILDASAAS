import { PolicyEngine } from '@buildasaas/policy';
import type { PolicyDecisionRecord } from '@buildasaas/shared-types';
import { describe, expect, it } from 'vitest';

import { PersistedDecisions, loadPolicyDecisionSink } from './policy-decisions.js';
import type { DecisionStore } from './policy-decisions.js';

class FakeStore implements DecisionStore {
  readonly written: PolicyDecisionRecord[] = [];
  constructor(private readonly fails: (decision: PolicyDecisionRecord) => boolean = () => false) {}

  record(decision: PolicyDecisionRecord): Promise<void> {
    if (this.fails(decision)) {
      return Promise.reject(new Error('database unavailable'));
    }
    this.written.push(decision);
    return Promise.resolve();
  }
}

const decide = (sink: PersistedDecisions, ...actions: string[]): void => {
  const engine = new PolicyEngine({ allowedActions: ['read'], sink });
  for (const action of actions) {
    engine.authorize({ actor: 'agent-path:run-1', action, resource: 'workspace:a.ts' });
  }
};

describe('policy decisions persisted by the worker', () => {
  it('writes every decision, in the order made, including those made before the pool existed', async () => {
    const sink = new PersistedDecisions();
    decide(sink, 'read');
    const store = new FakeStore();
    sink.attach(store);
    decide(sink, 'write', 'read');
    await sink.flush();
    expect(store.written.map((decision) => [decision.action, decision.result])).toEqual([
      ['read', 'allow'],
      ['write', 'deny'],
      ['read', 'allow'],
    ]);
  });

  it('reports a write that failed and carries on with the rest, without retrying it', async () => {
    const lines: string[] = [];
    const sink = new PersistedDecisions(10, (line) => lines.push(line));
    const store = new FakeStore((decision) => decision.action === 'write');
    sink.attach(store);
    decide(sink, 'read', 'write', 'read');
    await sink.flush();
    expect(store.written).toHaveLength(2);
    expect(sink.counts()).toEqual({ pending: 0, dropped: 0, failed: 1 });
    expect(lines[0]).toMatch(
      /could not write write on workspace:a\.ts \(deny\): database unavailable/,
    );
    expect(lines.at(-1)).toMatch(/0 dropped and 1 failed to write since start/);
  });

  it('drops the oldest unwritten decision past its bound, and says so', async () => {
    const lines: string[] = [];
    const sink = new PersistedDecisions(2, (line) => lines.push(line));
    decide(sink, 'a', 'b', 'c');
    expect(sink.counts()).toEqual({ pending: 2, dropped: 1, failed: 0 });
    const store = new FakeStore();
    sink.attach(store);
    await sink.flush();
    expect(store.written.map((decision) => decision.action)).toEqual(['b', 'c']);
    expect(lines[0]).toMatch(/more than 2 are waiting to be written/);
  });

  it('is off unless POLICY_DECISIONS=persist, and refuses any other value', () => {
    expect(loadPolicyDecisionSink({})).toBeUndefined();
    expect(loadPolicyDecisionSink({ POLICY_DECISIONS: 'persist' })).toBeInstanceOf(
      PersistedDecisions,
    );
    expect(() => loadPolicyDecisionSink({ POLICY_DECISIONS: 'yes' })).toThrow(
      /POLICY_DECISIONS must be 'persist' or unset/,
    );
  });
});

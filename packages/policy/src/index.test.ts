import { describe, expect, it } from 'vitest';
import { InMemoryDecisionSink, PolicyEngine, authorize, loadPolicyEngine } from './index.js';

const base = { actor: 'agent:backend', action: 'read', resource: 'repo:x' };

describe('policy engine', () => {
  it('denies by default', () => {
    // `model_call` is not a live-system action, so the deny can only come from the empty allowlist —
    // `deploy` would be caught by the trust rule first and never reach deny-by-default.
    const decision = new PolicyEngine().authorize({ ...base, action: 'model_call' });
    expect(decision.result).toBe('deny');
    expect(decision.reason).toMatch(/deny-by-default/);
  });

  it('allows an explicitly allowed action', () => {
    const engine = new PolicyEngine({ allowedActions: ['read'] });
    expect(engine.authorize(base).result).toBe('allow');
  });

  it('halts on a global kill switch', () => {
    const engine = new PolicyEngine({
      allowedActions: ['read'],
      killSwitches: [{ scope: 'global', scopeRef: null, enabled: true, reason: 'incident' }],
    });
    const decision = engine.authorize(base);
    expect(decision.result).toBe('deny');
    expect(decision.reason).toMatch(/kill switch/);
  });

  it('scopes kill switches to a product', () => {
    const engine = new PolicyEngine({
      allowedActions: ['read'],
      killSwitches: [{ scope: 'product', scopeRef: 'p1', enabled: true, reason: 'suspended' }],
    });
    expect(engine.authorize({ ...base, context: { productId: 'p1' } }).result).toBe('deny');
    expect(engine.authorize({ ...base, context: { productId: 'p2' } }).result).toBe('allow');
  });

  it('requires confirmation for irreversible actions', () => {
    const engine = new PolicyEngine({ allowedActions: ['deploy'] });
    // A live-system action now needs substantiated trust before the confirmation rule is reached
    // (R18–R20). The subject of this test is the confirmation rule, so the trust is supplied.
    expect(
      engine.authorize({ ...base, action: 'deploy', context: { trustLabel: 'trusted' } }).result,
    ).toBe('require_approval');
    expect(
      engine.authorize({
        ...base,
        action: 'deploy',
        context: { trustLabel: 'trusted', irreversibleConfirmed: true },
      }).result,
    ).toBe('allow');
  });

  it('asks a human for an allowed action at or above the approval threshold, and an approval answers it', () => {
    const engine = new PolicyEngine({
      allowedActions: ['read', 'write', 'deploy'],
      approvalThreshold: 'write',
    });
    expect(engine.authorize(base).result).toBe('allow');
    const write = engine.authorize({ ...base, action: 'write' });
    expect(write.result).toBe('require_approval');
    expect(write.reason).toBe("write action 'write' is at or above the approval threshold (write)");
    const approved = engine.authorize({ ...base, action: 'write', context: { approved: true } });
    expect(approved.result).toBe('allow');
    expect(approved.reason).toMatch(/a recorded approval covers it/);

    const liveOnly = new PolicyEngine({
      allowedActions: ['write', 'deploy'],
      approvalThreshold: 'live-system',
    });
    expect(liveOnly.authorize({ ...base, action: 'write' }).result).toBe('allow');
    // A confirmed deploy is still at the threshold: the confirmation answers the irreversible guard only.
    const deploy = liveOnly.authorize({
      ...base,
      action: 'deploy',
      context: { trustLabel: 'trusted', irreversibleConfirmed: true },
    });
    expect(deploy.result).toBe('require_approval');
    expect(deploy.reason).toMatch(/approval threshold \(live-system\)/);
  });

  it('never lets an approval unlock a refusal', () => {
    const engine = new PolicyEngine({
      allowedActions: ['write', 'deploy'],
      approvalThreshold: 'write',
      killSwitches: [{ scope: 'product', scopeRef: 'p1', enabled: true, reason: 'incident' }],
    });
    const approved = { approved: true } as const;
    // Not allowlisted, untrusted, or switched off: an approval changes none of them.
    expect(engine.authorize({ ...base, action: 'migrate', context: approved }).result).toBe('deny');
    expect(engine.authorize({ ...base, action: 'deploy', context: approved }).result).toBe('deny');
    expect(
      engine.authorize({ ...base, action: 'write', context: { ...approved, productId: 'p1' } }).result,
    ).toBe('deny');
  });

  it('reads the threshold from the environment, and refuses one it does not know', () => {
    expect(
      loadPolicyEngine({ POLICY_ALLOWED_ACTIONS: 'write', POLICY_APPROVAL_THRESHOLD: 'write' }).authorize({
        ...base,
        action: 'write',
      }).result,
    ).toBe('require_approval');
    expect(loadPolicyEngine({ POLICY_ALLOWED_ACTIONS: 'write' }).authorize({ ...base, action: 'write' }).result).toBe(
      'allow',
    );
    expect(() => loadPolicyEngine({ POLICY_APPROVAL_THRESHOLD: 'everything' })).toThrow(
      /POLICY_APPROVAL_THRESHOLD must be one of write, live-system/,
    );
  });

  it('blocks over-budget actions', () => {
    const engine = new PolicyEngine({
      allowedActions: ['model_call'],
      budget: { remainingUsd: 1, remainingTokens: 100 },
    });
    expect(
      engine.authorize({ ...base, action: 'model_call', context: { spendUsd: 2 } }).result,
    ).toBe('deny');
    expect(
      engine.authorize({
        ...base,
        action: 'model_call',
        context: { spendUsd: 0.5, estimatedTokens: 50 },
      }).result,
    ).toBe('allow');
  });

  it('honours graded circuit breakers', () => {
    const humanOnly = new PolicyEngine({
      allowedActions: ['read', 'deploy'],
      breakers: { humanOnly: true },
    });
    expect(humanOnly.authorize(base).result).toBe('allow');
    // Supplied for the same reason as above: these assertions are about the breaker, not the trust
    // rule, so each live-system request carries substantiated trust and cannot deny for the wrong one.
    expect(
      humanOnly.authorize({ ...base, action: 'deploy', context: { trustLabel: 'trusted' } }).result,
    ).toBe('require_approval');

    const spend = new PolicyEngine({
      allowedActions: ['model_call'],
      breakers: { pauseSpend: true },
    });
    expect(spend.authorize({ ...base, action: 'model_call' }).result).toBe('deny');

    const deploy = new PolicyEngine({
      allowedActions: ['deploy'],
      breakers: { pauseDeploy: true },
    });
    expect(
      deploy.authorize({ ...base, action: 'deploy', context: { trustLabel: 'trusted' } }).result,
    ).toBe('deny');

    // Human-only mode only tightens: a pause, the allowlist or the budget still refuses outright,
    // rather than becoming an approval that one recorded decision would unlock.
    const pausedHumanOnly = new PolicyEngine({
      allowedActions: ['deploy'],
      breakers: { humanOnly: true, pauseDeploy: true },
    });
    expect(
      pausedHumanOnly.authorize({ ...base, action: 'deploy', context: { trustLabel: 'trusted' } })
        .result,
    ).toBe('deny');
    expect(
      new PolicyEngine({ allowedActions: ['read'], breakers: { humanOnly: true } }).authorize({
        ...base,
        action: 'write_file',
      }).result,
    ).toBe('deny');

    const open = new PolicyEngine({ allowedActions: ['read'], breakers: { open: true } });
    expect(open.authorize(base).result).toBe('deny');
  });

  it('records decisions and counts them for telemetry', () => {
    const sink = new InMemoryDecisionSink();
    const engine = new PolicyEngine({ allowedActions: ['read'], sink });
    engine.authorize(base);
    engine.authorize(base);
    engine.authorize({ ...base, action: 'deploy' });

    expect(sink.decisions).toHaveLength(3);
    expect(sink.countByAction()).toEqual({ read: 2, deploy: 1 });
    expect(sink.countByResult()).toEqual({ allow: 2, deny: 1 });
  });

  it('exposes a deny-everything default', () => {
    const decision = authorize({ ...base, action: 'model_call' });
    expect(decision.result).toBe('deny');
    expect(decision.reason).toMatch(/deny-by-default/);
  });
});

describe('budget context validation', () => {
  const engine = new PolicyEngine({
    allowedActions: ['model_call'],
    budget: { remainingUsd: 1, remainingTokens: 100 },
  });

  it('denies non-finite or negative spend (NaN would bypass a naive comparison)', () => {
    for (const spendUsd of [Number.NaN, Number.POSITIVE_INFINITY, -100]) {
      const decision = engine.authorize({ ...base, action: 'model_call', context: { spendUsd } });
      expect(decision.result, String(spendUsd)).toBe('deny');
    }
  });

  it('denies negative token estimates', () => {
    const decision = engine.authorize({
      ...base,
      action: 'model_call',
      context: { estimatedTokens: -1 },
    });
    expect(decision.result).toBe('deny');
  });
});

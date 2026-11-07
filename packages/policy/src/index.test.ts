import { describe, expect, it } from 'vitest';
import { InMemoryDecisionSink, PolicyEngine, authorize } from './index.js';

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

  it('records the hash of the policy each decision was made under', () => {
    const sink = new InMemoryDecisionSink();
    const engine = new PolicyEngine({ allowedActions: ['read', 'write'], sink });
    engine.authorize(base);
    expect(sink.decisions[0]?.policyHash).toBe(engine.policyHash);
    expect(engine.policyHash).toMatch(/^policy@1:[0-9a-f]{16}$/);
    // The order a set was configured in decides nothing, so it changes nothing.
    expect(new PolicyEngine({ allowedActions: ['write', 'read'] }).policyHash).toBe(
      engine.policyHash,
    );
    // Anything that can change a decision changes the hash.
    expect(new PolicyEngine({ allowedActions: ['read'] }).policyHash).not.toBe(engine.policyHash);
    expect(
      new PolicyEngine({ allowedActions: ['read', 'write'], breakers: { humanOnly: true } })
        .policyHash,
    ).not.toBe(engine.policyHash);
    expect(
      new PolicyEngine({
        allowedActions: ['read', 'write'],
        budget: { remainingUsd: 1, remainingTokens: 10 },
      }).policyHash,
    ).not.toBe(engine.policyHash);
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

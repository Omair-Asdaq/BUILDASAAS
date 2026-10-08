import { describe, expect, it } from 'vitest';

import { PolicyEngine } from './engine.js';

describe('action classification', () => {
  const engine = new PolicyEngine({ allowedActions: ['read', 'deploy', 'sandbox_exec'] });

  it('derives the blast radius from the sets the decision already uses', () => {
    expect(engine.classify('read')).toBe('read-only');
    expect(engine.classify('sandbox_exec')).toBe('write');
    expect(engine.classify('deploy')).toBe('live-system');
    expect(engine.classify('migration')).toBe('live-system');
    expect(engine.classify('wipe')).toBe('live-system');
  });

  it('classifies rollback as live-system, so it needs substantiated trust like a deploy', () => {
    // A rollback changes a live environment as surely as a deploy does; treating it as an ordinary
    // write would let untrusted input reverse a production change.
    expect(engine.classify('rollback')).toBe('live-system');
  });
});

/**
 * R18–R20: the grant lives in policy, not in a prompt. `deploy` is deliberately allowlisted in these
 * tests, so a denial can only come from the trust rule — never from deny-by-default.
 */
describe('untrusted input cannot drive a live-system action', () => {
  const engine = new PolicyEngine({ allowedActions: ['read', 'sandbox_exec', 'deploy'] });

  it('refuses it even though the action is allowed', () => {
    const decision = engine.authorize({
      actor: 'agent:backend',
      action: 'deploy',
      resource: 'prod',
      context: { trustLabel: 'untrusted', provenanceId: 'prov-1' },
    });

    expect(decision.result).toBe('deny');
    expect(decision.reason).toMatch(/untrusted/);
  });

  it('still allows the same action from trusted lineage, once a human has confirmed it', () => {
    const decision = engine.authorize({
      actor: 'agent:devops',
      action: 'deploy',
      resource: 'prod',
      // Every live-system action is also irreversible, so it needs explicit confirmation — that is
      // the human gate doing its job, not the trust rule.
      context: { trustLabel: 'trusted', irreversibleConfirmed: true },
    });

    expect(decision.result).toBe('allow');
  });

  /**
   * The hole this closes (R18–R20): the rule used to refuse only an *explicit* `untrusted` label, so a
   * caller that said nothing got a live-system action through. Silence is the common case — every
   * stage that never thought about trust — which made the control only as good as remembering to set
   * the label. Absence is now a refusal, and the executor always resolves a label, so this branch is
   * what protects a caller that bypasses the executor entirely.
   */
  it('refuses a live-system action that carries no trust label at all', () => {
    const decision = engine.authorize({
      actor: 'agent:backend',
      action: 'deploy',
      resource: 'prod',
      context: { irreversibleConfirmed: true },
    });

    expect(decision.result).toBe('deny');
    expect(decision.reason).toMatch(/untrusted/);
  });

  it('refuses a live-system action whose context is absent entirely', () => {
    const decision = engine.authorize({ actor: 'agent:backend', action: 'deploy', resource: 'prod' });

    expect(decision.result).toBe('deny');
    expect(decision.reason).toMatch(/no substantiated trust/);
  });

  it('parks a trusted live-system action for approval rather than denying it', () => {
    const decision = engine.authorize({
      actor: 'agent:devops',
      action: 'deploy',
      resource: 'prod',
      context: { trustLabel: 'trusted' },
    });

    expect(decision.result).toBe('require_approval');
    expect(decision.reason).not.toMatch(/untrusted/);
  });

  it('does not block an untrusted read', () => {
    const decision = engine.authorize({
      actor: 'agent:research',
      action: 'read',
      resource: 'web',
      context: { trustLabel: 'untrusted' },
    });

    expect(decision.result).toBe('allow');
  });

  it('refuses rather than downgrading when a human-only breaker is open', () => {
    const humanOnly = new PolicyEngine({
      allowedActions: ['deploy'],
      breakers: { humanOnly: true },
    });

    const decision = humanOnly.authorize({
      actor: 'agent:backend',
      action: 'deploy',
      resource: 'prod',
      context: { trustLabel: 'untrusted' },
    });

    // The breaker on its own would say require_approval; the trust rule must be able to say no.
    expect(decision.result).toBe('deny');
    expect(decision.reason).toMatch(/untrusted/);
  });
});

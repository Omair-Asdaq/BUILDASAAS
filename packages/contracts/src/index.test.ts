import { describe, expect, it } from 'vitest';

import {
  CancelRunBodySchema,
  CancelRunResultSchema,
  ClaimResolutionBodySchema,
  ClaimResolutionSchema,
  CreateRunBodySchema,
  agentPathStages,
  researchStages,
  DecisionBodySchema,
  RUN_KINDS,
  RUN_STATUSES,
  ReleaseReservationBodySchema,
  RunStatusSchema,
  SettleReservationBodySchema,
  SetKillSwitchBodySchema,
} from './index.js';

const stage = { key: 'build', action: 'sandbox_exec', resource: 'repo' };

describe('contracts', () => {
  it('builds the four agent-path stages for a task, each carrying it, and only code not retry-safe', () => {
    const stages = agentPathStages('  Build a slugify function with tests.  ');
    expect(stages.map((entry) => [entry.key, entry.action, entry.retrySafe])).toEqual([
      ['plan', 'read', true],
      ['code', 'write', false],
      ['test', 'sandbox_exec', true],
      ['review', 'read', true],
    ]);
    expect(
      stages.every((entry) => entry.params?.spec === 'Build a slugify function with tests.'),
    ).toBe(true);
    expect(CreateRunBodySchema.safeParse({ kind: 'build', stages }).success).toBe(true);
  });

  it('appends the package stage after the review only when the task asks to be released', () => {
    const released = agentPathStages('Build a slugify function with tests.', { release: true });
    expect(released.map((entry) => entry.key)).toEqual(['plan', 'code', 'test', 'review', 'package']);
    expect(released.at(-1)).toMatchObject({
      action: 'package',
      resource: 'image:workspace',
      retrySafe: true,
      params: { spec: 'Build a slugify function with tests.' },
    });
    expect(CreateRunBodySchema.safeParse({ kind: 'build', stages: released }).success).toBe(true);
    expect(agentPathStages('Build a slugify function with tests.', { release: false })).toHaveLength(4);
  });

  it('builds the four research stages, each carrying the request, with collect as web_fetch', () => {
    const request = {
      goal: 'Find invoicing pains',
      market: 'invoicing',
      sources: [{ url: 'https://forum.example/a', category: 'community' as const }],
    };
    const stages = researchStages(request);
    expect(stages.map((entry) => [entry.key, entry.action])).toEqual([
      ['scope', 'read'],
      ['collect', 'web_fetch'],
      ['normalize', 'read'],
      ['score', 'read'],
    ]);
    expect(stages.every((entry) => entry.params?.goal === 'Find invoicing pains')).toBe(true);
    expect(CreateRunBodySchema.safeParse({ kind: 'research', stages }).success).toBe(true);
  });

  it('refuses a research source that is not https', () => {
    expect(() =>
      researchStages({
        goal: 'goal!',
        market: 'mk',
        sources: [{ url: 'http://x.example', category: 'review' }],
      }),
    ).toThrow();
  });

  it('refuses a task too short to build from', () => {
    expect(() => agentPathStages('   do it ')).toThrow();
  });

  it('keeps every persisted run state distinct', () => {
    // `canceled` is a persisted state of its own since `0022_run_cancel`: a run an operator stopped is
    // never merged with `failed` or `unresolved`, and the console can filter for it.
    expect(RUN_STATUSES).toEqual([
      'pending',
      'running',
      'succeeded',
      'failed',
      'unresolved',
      'canceled',
    ]);
    expect(RunStatusSchema.safeParse('canceled').success).toBe(true);
    // The cancel request is intent with an optional reason, and never names the actor itself.
    expect(CancelRunBodySchema.safeParse({}).success).toBe(true);
    expect(CancelRunBodySchema.safeParse({ reason: 'the brief changed' }).success).toBe(true);
    expect(CancelRunBodySchema.safeParse({ reason: '' }).success).toBe(false);
    expect(CancelRunBodySchema.safeParse({ actor: 'admin' }).success).toBe(false);
    expect(
      CancelRunResultSchema.safeParse({
        runId: 'run-1',
        status: 'cancel_requested',
        cancelRequestedAt: '2026-11-01T10:00:00.000Z',
      }).success,
    ).toBe(true);
  });

  it('accepts a run without an actor and refuses one that names an actor', () => {
    expect(CreateRunBodySchema.safeParse({ kind: 'build', stages: [stage] }).success).toBe(true);
    expect(
      CreateRunBodySchema.safeParse({ kind: 'build', stages: [stage], actor: 'someone-else' })
        .success,
    ).toBe(false);
  });

  it('refuses a run id the job queue would refuse (all digits, or a colon)', () => {
    for (const runId of ['1001', 'proj:42']) {
      expect(CreateRunBodySchema.safeParse({ kind: 'build', runId, stages: [stage] }).success).toBe(
        false,
      );
    }
    expect(
      CreateRunBodySchema.safeParse({ kind: 'build', runId: 'run-1001', stages: [stage] }).success,
    ).toBe(true);
  });

  it('refuses a run with no stages, an unknown kind, or an id with path characters', () => {
    expect(CreateRunBodySchema.safeParse({ kind: 'build', stages: [] }).success).toBe(false);
    expect(CreateRunBodySchema.safeParse({ kind: 'nope', stages: [stage] }).success).toBe(false);
    expect(
      CreateRunBodySchema.safeParse({ kind: 'build', runId: '../x', stages: [stage] }).success,
    ).toBe(false);
    expect(RUN_KINDS).toContain('build');
  });

  it('refuses duplicate stage keys even when their parameters differ', () => {
    expect(CreateRunBodySchema.safeParse({ kind: 'build', stages: [
      { ...stage, params: { version: 1 } }, { ...stage, params: { version: 2 } },
    ] }).success).toBe(false);
  });

  it('requires a rationale to deny, not to approve', () => {
    expect(DecisionBodySchema.safeParse({ outcome: 'approved' }).success).toBe(true);
    expect(DecisionBodySchema.safeParse({ outcome: 'denied' }).success).toBe(false);
    expect(DecisionBodySchema.safeParse({ outcome: 'denied', rationale: '   ' }).success).toBe(
      false,
    );
    expect(DecisionBodySchema.safeParse({ outcome: 'denied', rationale: 'unsafe' }).success).toBe(
      true,
    );
    expect(DecisionBodySchema.safeParse({ outcome: 'escalated', rationale: 'x' }).success).toBe(
      false,
    );
  });

  it('requires a scope reference exactly when the switch is scoped', () => {
    const ok = (body: unknown): boolean => SetKillSwitchBodySchema.safeParse(body).success;
    expect(ok({ scope: 'global', enabled: true, reason: 'stop' })).toBe(true);
    expect(ok({ scope: 'global', scopeRef: 'p1', enabled: true, reason: 'stop' })).toBe(false);
    expect(ok({ scope: 'product', enabled: true, reason: 'stop' })).toBe(false);
    expect(ok({ scope: 'product', scopeRef: 'p1', enabled: false, reason: 'resume' })).toBe(true);
    expect(ok({ scope: 'global', enabled: true, reason: '' })).toBe(false);
  });

  it('accepts only a real resolution with named evidence, and no `unknown` outcome', () => {
    const resolution = (body: unknown): boolean => ClaimResolutionBodySchema.safeParse(body).success;
    const evidence = { reference: 'OPS-4821' };

    expect(resolution({ stageKey: 'code', effectKey: 'write', outcome: 'applied', evidence })).toBe(
      true,
    );
    expect(
      resolution({
        stageKey: 'code',
        effectKey: 'write',
        outcome: 'not-applied',
        evidence: { ...evidence, detail: 'checked the provider console' },
      }),
    ).toBe(true);
    // A resolution that resolves nothing, evidence with no reference, and an unnamed claim.
    expect(resolution({ stageKey: 'code', effectKey: 'write', outcome: 'unknown', evidence })).toBe(
      false,
    );
    expect(resolution({ stageKey: 'code', effectKey: 'write', outcome: 'applied' })).toBe(false);
    expect(
      resolution({ stageKey: 'code', effectKey: 'write', outcome: 'applied', evidence: { reference: ' ' } }),
    ).toBe(false);
    expect(resolution({ stageKey: '', effectKey: 'write', outcome: 'applied', evidence })).toBe(false);
    expect(resolution({ effectKey: 'write', outcome: 'applied', evidence })).toBe(false);

    // What the route answers: the attestation and what the ledger did with it are separate fields.
    expect(
      ClaimResolutionSchema.safeParse({
        runId: 'run-1',
        stageKey: 'code',
        effectKey: 'write',
        outcome: 'not-applied',
        result: 'already-applied',
        evidence,
        actor: 'operator',
        at: '2026-11-01T10:00:00.000Z',
      }).success,
    ).toBe(true);
    expect(
      ClaimResolutionSchema.safeParse({
        runId: 'run-1',
        stageKey: 'code',
        effectKey: 'write',
        outcome: 'not-applied',
        result: 'not-found',
        evidence,
        actor: 'operator',
        at: '2026-11-01T10:00:00.000Z',
      }).success,
    ).toBe(false);
  });

  it('accepts a settlement with actuals and named evidence, and nothing else', () => {
    const settle = (body: unknown): boolean => SettleReservationBodySchema.safeParse(body).success;
    const evidence = { reference: 'PROVIDER-7781' };

    expect(settle({ actualTokens: 0, actualUsd: 0, evidence })).toBe(true);
    expect(
      settle({
        actualTokens: 1_234,
        actualUsd: 0.1875,
        evidence: { ...evidence, detail: 'the provider console shows the charge' },
      }),
    ).toBe(true);

    // Neither number is optional, and neither may be negative, fractional or non-finite.
    expect(settle({ actualUsd: 0.1, evidence })).toBe(false);
    expect(settle({ actualTokens: 10, evidence })).toBe(false);
    expect(settle({ actualTokens: 10, actualUsd: -0.01, evidence })).toBe(false);
    expect(settle({ actualTokens: -1, actualUsd: 0.1, evidence })).toBe(false);
    expect(settle({ actualTokens: 1.5, actualUsd: 0.1, evidence })).toBe(false);
    expect(settle({ actualTokens: 10, actualUsd: Number.POSITIVE_INFINITY, evidence })).toBe(false);

    // Evidence is a named reference, and the body is strict: an actor is the token's, not the caller's.
    expect(settle({ actualTokens: 10, actualUsd: 0.1 })).toBe(false);
    expect(settle({ actualTokens: 10, actualUsd: 0.1, evidence: {} })).toBe(false);
    expect(settle({ actualTokens: 10, actualUsd: 0.1, evidence: { reference: '  ' } })).toBe(false);
    expect(
      settle({ actualTokens: 10, actualUsd: 0.1, evidence, actor: 'someone-else' }),
    ).toBe(false);
    expect(
      settle({ actualTokens: 10, actualUsd: 0.1, evidence: { reference: 'x', workStopped: true } }),
    ).toBe(false);
  });

  it('accepts a release with evidence and no numbers at all', () => {
    const release = (body: unknown): boolean => ReleaseReservationBodySchema.safeParse(body).success;

    expect(release({ evidence: { reference: 'OPS-4821' } })).toBe(true);
    expect(release({ evidence: { reference: 'OPS-4821', detail: 'the request never left the host' } })).toBe(
      true,
    );

    // A release says nothing was spent, so it cannot carry an amount.
    expect(release({ evidence: { reference: 'OPS-4821' }, actualTokens: 0 })).toBe(false);
    expect(release({ evidence: { reference: 'OPS-4821' }, actualUsd: 0 })).toBe(false);
    expect(release({})).toBe(false);
    expect(release({ evidence: { reference: '' } })).toBe(false);
    expect(release({ evidence: { detail: 'checked' } })).toBe(false);
  });
});

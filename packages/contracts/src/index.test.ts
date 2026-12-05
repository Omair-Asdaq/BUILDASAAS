import { describe, expect, it } from 'vitest';

import {
  CreateRunBodySchema,
  ResearchRequestSchema,
  RESEARCH_MAX_SOURCES,
  adoptedScopeStages,
  agentPathStages,
  capstoneStages,
  productStages,
  researchDisabledStages,
  researchStages,
  resolvedResearchMode,
  DecisionBodySchema,
  RUN_KINDS,
  RUN_STATUSES,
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

  it('builds the five research stages, each carrying the request, with collect as web_fetch', () => {
    const request = {
      goal: 'Find invoicing pains',
      market: 'invoicing',
      sources: [{ url: 'https://forum.example/a', category: 'community' as const }],
    };
    const stages = researchStages(request);
    expect(stages.map((entry) => [entry.key, entry.action])).toEqual([
      ['scope', 'read'],
      // A supplied-only run never searches, so its discover is a read and needs no `web_search` grant.
      ['discover', 'read'],
      ['collect', 'web_fetch'],
      ['normalize', 'read'],
      ['score', 'read'],
    ]);
    expect(stages.every((entry) => entry.params?.goal === 'Find invoicing pains')).toBe(true);
    expect(CreateRunBodySchema.safeParse({ kind: 'research', stages }).success).toBe(true);
  });

  it('accepts a research request with no sources when discovery is allowed, and authorises discovery', () => {
    const request = {
      goal: 'Find invoicing pains',
      market: 'invoicing',
      discovery: { mode: 'auto' as const, provider: 'duckduckgo' as const },
    };
    expect(ResearchRequestSchema.safeParse(request).success).toBe(true);
    const stages = researchStages(request);
    expect(stages.find((entry) => entry.key === 'discover')?.action).toBe('web_search');
    expect(stages.find((entry) => entry.key === 'collect')?.action).toBe('web_fetch');
    expect(CreateRunBodySchema.safeParse({ kind: 'research', stages }).success).toBe(true);
  });

  it('defaults the mode from the sources given, and refuses supplied mode with none', () => {
    expect(resolvedResearchMode({})).toBe('auto');
    expect(resolvedResearchMode({ sources: [] })).toBe('auto');
    expect(resolvedResearchMode({ sources: [{ url: 'https://a.example' }] })).toBe('supplied');
    expect(resolvedResearchMode({ sources: [], discovery: { mode: 'mixed' } })).toBe('mixed');
    expect(
      ResearchRequestSchema.safeParse({
        goal: 'Find invoicing pains',
        market: 'invoicing',
        discovery: { mode: 'supplied' },
      }).success,
    ).toBe(false);
  });

  it('caps sources at the same 25 the worker enforces, and bounds the domain filters', () => {
    expect(RESEARCH_MAX_SOURCES).toBe(25);
    const many = Array.from({ length: 26 }, (_unused, index) => ({
      url: `https://a${String(index)}.example/x`,
      category: 'market' as const,
    }));
    expect(
      ResearchRequestSchema.safeParse({ goal: 'Find pains', market: 'invoicing', sources: many })
        .success,
    ).toBe(false);
    expect(
      ResearchRequestSchema.safeParse({
        goal: 'Find pains',
        market: 'invoicing',
        discovery: { includeDomains: ['example.com'], excludeDomains: ['not a domain'] },
      }).success,
    ).toBe(false);
  });

  it('builds a product run: research, a scope to approve, then the agent path on that scope', () => {
    const stages = productStages({
      goal: 'Find invoicing pains',
      market: 'invoicing',
      sources: [{ url: 'https://forum.example/a', category: 'community' }],
    });
    expect(stages.map((entry) => entry.key)).toEqual([
      'scope',
      'discover',
      'collect',
      'normalize',
      'score',
      'concept',
      'specify',
      'plan',
      'code',
      'test',
      'review',
    ]);
    // The build stages carry no task of their own: the approved brief is the only specification.
    for (const entry of stages.slice(7)) {
      expect(entry.params).toEqual({ adoptedScope: true });
    }
    expect(stages.find((entry) => entry.key === 'code')?.retrySafe).toBe(false);
    expect(CreateRunBodySchema.safeParse({ kind: 'product', stages }).success).toBe(true);
  });

  it('builds the no-research arm with no research stage scheduled at all', () => {
    const request = {
      goal: 'Find invoicing pains',
      market: 'invoicing',
      sources: [{ url: 'https://forum.example/a', category: 'community' as const }],
    };
    const spec = 'build a small invoice API with an approval step';
    const stages = productStages(request, { research: false, spec });
    expect(stages.map((entry) => entry.key)).toEqual(['plan', 'code', 'test', 'review']);
    // The brief is the provided typed spec, not an adopted scope from a research run that never ran.
    expect(stages.every((entry) => entry.params?.spec === spec)).toBe(true);
    expect(stages.some((entry) => entry.params?.adoptedScope === true)).toBe(false);

    // The capstone arm follows the same rule: research omitted, build/deploy/operate/portfolio kept.
    const capstone = capstoneStages(request, {
      research: false,
      spec,
      imageBuild: 'build-image',
      deploy: 'deploy',
      operate: 'operate',
      portfolio: 'portfolio',
    });
    expect(capstone.map((entry) => entry.key)).toEqual([
      'plan',
      'code',
      'test',
      'review',
      'build-image',
      'deploy',
      'operate',
      'portfolio',
    ]);

    expect(researchDisabledStages({ spec }).map((entry) => entry.key)).toEqual(['plan', 'code', 'test', 'review']);
    // A separately approved existing scope is the other allowed specification source.
    expect(
      researchDisabledStages({ scopeRun: 'run-existing' }).every(
        (entry) => entry.params?.scopeRun === 'run-existing',
      ),
    ).toBe(true);
    // Neither is refused at build time: a no-research run with no brief could not get past planning.
    expect(() => researchDisabledStages()).toThrow(/typed brief|approved existing scope/);
    expect(() => productStages({ goal: 'g', market: 'm' }, { research: false })).toThrow(
      /typed brief|approved existing scope/,
    );
  });

  it('builds from another run’s scope only by a valid run id', () => {
    expect(
      adoptedScopeStages('run-research-1').every(
        (entry) => entry.params?.scopeRun === 'run-research-1',
      ),
    ).toBe(true);
    expect(() => adoptedScopeStages('../x')).toThrow();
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
    expect(RUN_STATUSES).toEqual(['pending', 'running', 'succeeded', 'failed', 'unresolved']);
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

  it('requires feedback to revise and a plan text to edit-plan', () => {
    const ok = (body: unknown): boolean => DecisionBodySchema.safeParse(body).success;
    // A revise with no instruction is a denial wearing a different label.
    expect(ok({ outcome: 'revise', rationale: 'wrong shape' })).toBe(false);
    expect(ok({ outcome: 'revise', rationale: 'wrong shape', feedback: '   ' })).toBe(false);
    expect(ok({ outcome: 'revise', rationale: 'wrong shape', feedback: 'split it in two' })).toBe(
      true,
    );
    // The rationale is required on both, exactly as it is to deny.
    expect(ok({ outcome: 'revise', feedback: 'split it in two' })).toBe(false);
    // An empty plan is not an edit.
    expect(ok({ outcome: 'edit-plan', rationale: 'I will write it' })).toBe(false);
    expect(ok({ outcome: 'edit-plan', rationale: 'I will write it', plan: '  ' })).toBe(false);
    expect(ok({ outcome: 'edit-plan', rationale: 'I will write it', plan: '1. do it' })).toBe(true);
    // Both are strict objects: a field neither outcome declares is refused, not ignored.
    expect(ok({ outcome: 'approved', rationale: '', feedback: 'x' })).toBe(false);
    expect(ok({ outcome: 'edit-plan', rationale: 'x', plan: 'y', feedback: 'z' })).toBe(false);
  });

  it('requires a scope reference exactly when the switch is scoped', () => {
    const ok = (body: unknown): boolean => SetKillSwitchBodySchema.safeParse(body).success;
    expect(ok({ scope: 'global', enabled: true, reason: 'stop' })).toBe(true);
    expect(ok({ scope: 'global', scopeRef: 'p1', enabled: true, reason: 'stop' })).toBe(false);
    expect(ok({ scope: 'product', enabled: true, reason: 'stop' })).toBe(false);
    expect(ok({ scope: 'product', scopeRef: 'p1', enabled: false, reason: 'resume' })).toBe(true);
    expect(ok({ scope: 'global', enabled: true, reason: '' })).toBe(false);
  });
});

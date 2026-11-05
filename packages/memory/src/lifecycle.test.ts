import { describe, expect, it } from 'vitest';

import {
  assertScopeExplicit,
  detectExternalChange,
  evaluateGlobalCandidate,
  evaluateGlobalKnowledge,
  evaluateProjectPromotion,
  isMeaningfulFailure,
  isStale,
  isWorthPersisting,
  maintain,
  newEvidenceItem,
  reconcileContradiction,
  relevantToProject,
  staleAfterDays,
  supersede,
  why,
} from './index.js';
import type {
  DecisionRecord,
  Evidence,
  FailureRecord,
  KnowledgeItem,
  Observation,
  PromotionSignals,
  Provenance,
} from './index.js';

function prov(overrides: Partial<Provenance> = {}): Provenance {
  return {
    source: 'agent:backend',
    date: '2026-01-01T00:00:00.000Z',
    verificationStatus: 'reproduced',
    ...overrides,
  };
}

function evidence(overrides: Partial<Evidence> = {}): Evidence {
  return {
    kind: 'test',
    summary: 'e2e passed',
    provenance: null,
    trustLabel: 'trusted',
    observedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function item(overrides: Partial<KnowledgeItem> = {}): KnowledgeItem {
  return {
    id: 'k1',
    layer: 'working',
    status: 'evidence',
    statement: 's',
    topic: 't',
    scope: 'project',
    confidence: 0.5,
    projectId: 'p1',
    provenance: prov(),
    tags: [],
    retrievalScore: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastVerifiedAt: null,
    supersededBy: null,
    deprecated: false,
    stale: false,
    contentHash: 'h',
    evidence: [],
    failure: null,
    decision: null,
    ...overrides,
  };
}

function observation(overrides: Partial<Observation> = {}): Observation {
  return {
    kind: 'discovery',
    statement: 'invoice export is a top request',
    topic: 'billing',
    scope: 'project',
    projectId: 'p1',
    provenance: prov(),
    at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function signals(overrides: Partial<PromotionSignals> = {}): PromotionSignals {
  return {
    independentObservations: 0,
    projects: [],
    reproducible: false,
    authoritativeSupport: false,
    contradictedByAuthority: false,
    ...overrides,
  };
}

describe('rule 1 — experience is evidence', () => {
  it('never starts above evidence', () => {
    const observed = newEvidenceItem(observation(), 'id-1');
    expect(observed.status).toBe('evidence');
    expect(observed.layer).toBe('working');
  });
});

describe('rule 2 — working memory is not automatically persistent', () => {
  it('drops routine observations and retains failures', () => {
    expect(isWorthPersisting(observation({ kind: 'routine' }))).toBe(false);
    expect(isWorthPersisting(observation({ kind: 'failure' }))).toBe(true);
    expect(isWorthPersisting(observation({ kind: 'routine', lastingValueReason: 'changed the design' }))).toBe(true);
  });
});

describe('rule 3 — project relevance', () => {
  it('does not treat an infinite observation count as corroboration', () => {
    const unverified = item({ evidence: [], provenance: prov({ verificationStatus: 'unverified' }) });
    expect(evaluateProjectPromotion(unverified, signals({ independentObservations: Infinity })).promote).toBe(false);
    expect(evaluateProjectPromotion(unverified, signals({ independentObservations: 1 })).promote).toBe(true);
  });

  it('blocks promotion without a project id, provenance or confidence', () => {
    const missingProject = evaluateProjectPromotion(item({ projectId: null }), signals());
    expect(missingProject.promote).toBe(false);
    expect(missingProject.target).toBe('project_candidate');

    const lowConfidence = evaluateProjectPromotion(item({ confidence: 0.2 }), signals());
    expect(lowConfidence.promote).toBe(false);

    const good = evaluateProjectPromotion(item({ confidence: 0.6 }), signals());
    expect(good.promote).toBe(true);
    expect(good.target).toBe('project_knowledge');
  });
});

describe('rule 4 — strictly stronger evidence for global', () => {
  const base = item({ status: 'project_knowledge', scope: 'reusable', layer: 'project', confidence: 0.9 });
  const candidate = { ...base, status: 'global_candidate' as const };

  it('makes a global candidate from project knowledge', () => {
    const result = evaluateGlobalCandidate(
      base,
      signals({ reproducible: true, independentObservations: 2, projects: ['p1'] }),
    );
    expect(result.promote).toBe(true);
    expect(result.target).toBe('global_candidate');
  });

  it('refuses the candidate stage without a reusable scope or reproducibility', () => {
    expect(evaluateGlobalCandidate(base, signals({ reproducible: true })).promote).toBe(true);
    expect(evaluateGlobalCandidate({ ...base, scope: 'project' }, signals({ reproducible: true })).promote).toBe(false);
    expect(evaluateGlobalCandidate(base, signals({ reproducible: false })).promote).toBe(false);
  });

  it('never skips the candidate stage — one stage per call', () => {
    const skipped = evaluateGlobalKnowledge(
      base,
      signals({ reproducible: true, independentObservations: 2, projects: ['p1', 'p2'] }),
    );
    expect(skipped.promote).toBe(false);
    expect(skipped.target).toBe('project_knowledge');

    const promoted = evaluateGlobalKnowledge(
      candidate,
      signals({ reproducible: true, independentObservations: 2, projects: ['p1', 'p2'] }),
    );
    expect(promoted.promote).toBe(true);
    expect(promoted.target).toBe('global_knowledge');
  });

  it('accepts authoritative support as an alternative to a second project', () => {
    const authoritative = evaluateGlobalKnowledge(
      candidate,
      signals({ reproducible: true, independentObservations: 2, projects: ['p1'], authoritativeSupport: true }),
    );
    expect(authoritative.promote).toBe(true);
  });

  it.each([
    ['duplicate', ['p1', 'p1']],
    ['whitespace duplicate', ['p1', ' p1 ']],
    ['empty identifier', ['p1', '  ']],
  ])('requires distinct nonempty project identifiers for %s', (_label, projects) => {
    const result = evaluateGlobalKnowledge(
      candidate,
      signals({ reproducible: true, independentObservations: 2, projects }),
    );
    expect(result.promote).toBe(false);
    expect(result.reasons).toContain('fewer than 2 distinct projects and no authoritative support');
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, 2.5])('rejects invalid observation count %s', (count) => {
    const result = evaluateGlobalKnowledge(
      candidate,
      signals({ reproducible: true, independentObservations: count, projects: ['p1', 'p2'] }),
    );
    expect(result.promote).toBe(false);
  });

  it('refuses when contradicted by an authoritative source', () => {
    const contradicted = evaluateGlobalKnowledge(
      candidate,
      signals({ reproducible: true, independentObservations: 2, projects: ['p1', 'p2'], contradictedByAuthority: true }),
    );
    expect(contradicted.promote).toBe(false);
  });
});

describe('rule 5 — scope is preserved', () => {
  it('requires an explicit scope and refuses task/project scope for global', () => {
    expect(() => assertScopeExplicit(undefined)).toThrow(/scope/);
    expect(() => assertScopeExplicit('nonsense')).toThrow(/scope/);
    expect(assertScopeExplicit('reusable')).toBe('reusable');

    const taskScoped = item({ status: 'project_knowledge', scope: 'task' });
    const result = evaluateGlobalCandidate(
      taskScoped,
      signals({ reproducible: true, independentObservations: 2, projects: ['p1', 'p2'] }),
    );
    expect(result.promote).toBe(false);
  });
});

describe('rule 6 — provenance is preserved', () => {
  it('answers "why?" from the row alone', () => {
    const text = why(
      item({
        provenance: prov({
          files: ['a.ts'],
          commits: ['abc123'],
          tests: ['billing.test.ts'],
          verificationStatus: 'independently-verified',
        }),
      }),
    );
    expect(text).toContain('source=agent:backend');
    expect(text).toContain('verification=independently-verified');
    expect(text).toContain('files=a.ts');
    expect(text).toContain('commits=abc123');
    expect(text).toContain('tests=billing.test.ts');
  });
});

describe('rule 7 — meaningful failures only', () => {
  it('drops transient noise and keeps a design flaw', () => {
    expect(isMeaningfulFailure('SyntaxError: unexpected token }')).toBe(false);
    expect(isMeaningfulFailure('Cannot find module "left-pad"')).toBe(false);
    expect(isMeaningfulFailure('ECONNREFUSED 127.0.0.1:5432')).toBe(false);
    expect(isMeaningfulFailure('the retry loop hides a design flaw: duplicate charges')).toBe(true);
  });
});

describe('rule 8 — failed approaches are retained', () => {
  it('keeps the root cause and the alternative that worked', () => {
    const failure: FailureRecord = {
      problem: 'duplicate charges',
      attempt: 'naive retry',
      result: 'two charges',
      rootCause: 'no idempotency key',
      conditions: 'on network timeout',
      alternativeThatWorked: 'idempotency key per order',
      evidence: [evidence()],
    };
    const observed = newEvidenceItem(observation({ kind: 'failure', failure }), 'id-2');
    expect(observed.failure).toEqual(failure);
  });
});

describe('rule 9 — decisions are distinguishable from advice', () => {
  it('retains the decision record and its status', () => {
    const decision: DecisionRecord = {
      decision: 'use Postgres for the knowledge plane',
      context: 'multi-tenant',
      alternatives: ['MySQL', 'SQLite'],
      reasoning: 'pgvector support',
      constraints: ['single region'],
      evidence: [],
      status: 'accepted',
    };
    const observed = newEvidenceItem(observation({ kind: 'decision', decision }), 'id-3');
    expect(observed.decision?.status).toBe('accepted');
    expect(observed.decision?.decision).toBe('use Postgres for the knowledge plane');
  });
});

describe('rule 10 — contradictions', () => {
  it('keeps competing conditions and both sides', () => {
    const a = item({ id: 'a', statement: 'use a read-through cache' });
    const b = item({ id: 'b', statement: 'do not cache pricing' });
    const contradiction = reconcileContradiction(a, b, {
      conditions: { a: 'read-heavy workload', b: 'write-heavy workload' },
      rationale: 'both correct under different conditions',
      at: '2026-02-01T00:00:00.000Z',
    });

    expect(contradiction.resolution).toBe('competing-conditions');
    expect(contradiction.conditions).toEqual({ a: 'read-heavy workload', b: 'write-heavy workload' });
    expect(contradiction.a).toBe('a');
    expect(contradiction.b).toBe('b');
    // nothing is overwritten
    expect(a.statement).toBe('use a read-through cache');
    expect(b.statement).toBe('do not cache pricing');
  });

  it('is unresolved when no conditions are given', () => {
    const contradiction = reconcileContradiction(item({ id: 'a' }), item({ id: 'b' }), {
      conditions: { a: '', b: '' },
      rationale: 'unclear',
      at: '2026-02-01T00:00:00.000Z',
    });
    expect(contradiction.resolution).toBe('unresolved');
  });
});

describe('rule 11 — obsolescence', () => {
  it('uses scope-dependent horizons', () => {
    expect(staleAfterDays(item({ scope: 'task' }))).toBe(14);
    expect(staleAfterDays(item({ scope: 'environment' }))).toBe(60);
    expect(staleAfterDays(item({ scope: 'stack' }))).toBe(120);
    expect(staleAfterDays(item({ scope: 'project' }))).toBe(365);
    expect(staleAfterDays(item({ scope: 'reusable' }))).toBe(730);
    expect(staleAfterDays(item({ layer: 'external' }))).toBe(90);
  });

  it('detects staleness and supersede preserves history', () => {
    const now = Date.parse('2026-01-20T00:00:00.000Z');
    const taskItem = item({ scope: 'task', createdAt: '2026-01-01T00:00:00.000Z' });
    expect(isStale(taskItem, now)).toBe(true);
    expect(isStale(item({ scope: 'reusable', createdAt: '2026-01-01T00:00:00.000Z' }), now)).toBe(false);

    const older = item({ id: 'old' });
    const newer = item({ id: 'new' });
    const superseded = supersede(older, newer, '2026-02-01T00:00:00.000Z');
    expect(superseded.status).toBe('superseded');
    expect(superseded.supersededBy).toBe('new');
    expect(older.status).toBe('evidence');
  });
});

describe('rule 12 — maintenance', () => {
  it('dedupes, merges evidence, marks stale and drops low-value working items', () => {
    const a = item({
      id: 'a',
      layer: 'project',
      status: 'project_knowledge',
      topic: 'billing',
      statement: 'Export invoices',
      confidence: 0.5,
      evidence: [evidence()],
    });
    const b = item({
      id: 'b',
      layer: 'project',
      status: 'project_knowledge',
      topic: 'billing',
      statement: 'export   invoices',
      confidence: 0.6,
    });
    const lowValue = item({ id: 'c', layer: 'working', confidence: 0.05, evidence: [] });
    const stale = item({
      id: 'd',
      layer: 'project',
      status: 'project_knowledge',
      scope: 'task',
      createdAt: '2020-01-01T00:00:00.000Z',
    });
    const deprecated = item({ id: 'e', layer: 'working', status: 'deprecated', deprecated: true });

    const report = maintain([a, b, lowValue, stale, deprecated], Date.parse('2026-06-01T00:00:00.000Z'));

    expect(report.dedupedMerged).toBe(1);
    expect(report.droppedLowValue).toBe(1);
    expect(report.deprecatedRetained).toBe(1);

    const ids = report.items.map((entry) => entry.id);
    expect(ids).not.toContain('c');
    expect(ids).toContain('e');

    const merged = report.items.find((entry) => entry.id === 'a');
    expect(merged?.evidence).toHaveLength(1);
    expect(merged?.confidence).toBeGreaterThan(0.6);

    const markedStale = report.items.find((entry) => entry.id === 'd');
    expect(markedStale?.stale).toBe(true);
  });
});

describe('external knowledge', () => {
  const external = item({
    layer: 'external',
    topic: 'postgres-rls',
    statement: 'use row level security',
    provenance: prov({
      source: 'docs',
      externalRef: { url: 'https://postgresql.org/rls', authority: 'postgresql.org', version: '16' },
    }),
  });

  it('promotes a summary + source, never a copy', () => {
    expect(relevantToProject(external, { stack: ['postgres'] })).toEqual({
      statement: 'use row level security',
      source: 'https://postgresql.org/rls',
      topic: 'postgres-rls',
    });
    expect(relevantToProject(external, { stack: ['rust'] })).toBeNull();
  });

  it('flags an external version change', () => {
    expect(detectExternalChange(external, '17').changed).toBe(true);
    expect(detectExternalChange(external, '16').changed).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';

import { RetrievalCache, corpusFingerprint } from './index.js';
import type { KnowledgeItem, Provenance, RetrievalRequest } from './index.js';

function prov(): Provenance {
  return { source: 'agent:backend', date: '2026-01-01T00:00:00.000Z', verificationStatus: 'reproduced' };
}

function item(overrides: Partial<KnowledgeItem> = {}): KnowledgeItem {
  return {
    id: 'k',
    layer: 'project',
    status: 'project_knowledge',
    statement: 's',
    topic: 't',
    scope: 'project',
    confidence: 0.6,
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

const request: RetrievalRequest = { task: 'design payment retries', role: 'coding' };

describe('corpusFingerprint', () => {
  it('changes on any corpus mutation', () => {
    const a = item({ id: 'a' });
    const b = item({ id: 'b', topic: 'other' });
    expect(corpusFingerprint([a])).not.toBe(corpusFingerprint([a, b]));
    expect(corpusFingerprint([a])).not.toBe(corpusFingerprint([{ ...a, retrievalScore: 0.5 }]));
    expect(corpusFingerprint([a])).not.toBe(
      corpusFingerprint([{ ...a, status: 'global_knowledge', layer: 'global' }]),
    );
  });
});

describe('RetrievalCache', () => {
  it('hits on a repeat request', () => {
    const cache = new RetrievalCache({ now: () => 0 });
    const corpus = [item({ id: 'a' })];

    const first = cache.getOrBuild(request, corpus);
    const second = cache.getOrBuild(request, corpus);

    expect(second).toBe(first);
    expect(cache.stats()).toMatchObject({ hits: 1, misses: 1 });
  });

  it('misses after a promotion changes the corpus fingerprint', () => {
    const cache = new RetrievalCache({ now: () => 0 });
    const before = item({ id: 'a' });
    const first = cache.getOrBuild(request, [before]);

    const after = { ...before, status: 'global_knowledge' as const, layer: 'global' as const, lastVerifiedAt: '2026-03-01T00:00:00.000Z' };
    const second = cache.getOrBuild(request, [after]);

    expect(second).not.toBe(first);
    expect(cache.stats().misses).toBeGreaterThanOrEqual(2);
  });

  it('misses after a supersede changes the corpus fingerprint', () => {
    const cache = new RetrievalCache({ now: () => 0 });
    const before = item({ id: 'a', retrievalScore: 0 });
    cache.getOrBuild(request, [before]);

    const superseded = item({ id: 'a', status: 'superseded', retrievalScore: 0.9 });
    cache.getOrBuild(request, [superseded]);
    expect(cache.stats().misses).toBeGreaterThanOrEqual(2);
  });

  it('expires by TTL (injected clock)', () => {
    let clock = 0;
    const cache = new RetrievalCache({ ttlMs: 100, now: () => clock });
    const corpus = [item({ id: 'a' })];

    cache.getOrBuild(request, corpus);
    expect(cache.get(request, corpus)).not.toBeUndefined();

    clock = 100;
    expect(cache.get(request, corpus)).toBeUndefined();
  });

  it('keys by project, so a context is never served across projects (R62)', () => {
    const cache = new RetrievalCache({ now: () => 0 });
    const corpus = [item({ id: 'a' })];

    const first = cache.getOrBuild({ ...request, projectId: 'p1' }, corpus);
    const second = cache.getOrBuild({ ...request, projectId: 'p2' }, corpus);
    const unscoped = cache.getOrBuild(request, corpus);

    expect(second).not.toBe(first);
    expect(unscoped).not.toBe(first);
    expect(cache.stats().misses).toBe(3);
  });
});

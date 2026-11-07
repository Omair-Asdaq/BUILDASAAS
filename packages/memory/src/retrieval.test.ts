import { describe, expect, it } from 'vitest';

import {
  applyRetrievalFeedback,
  buildRetrievalContext,
  resolveOverrides,
  retrievalProfile,
  tierOf,
} from './index.js';
import type { KnowledgeItem, Provenance } from './index.js';

function prov(overrides: Partial<Provenance> = {}): Provenance {
  return { source: 'agent:backend', date: '2026-01-01T00:00:00.000Z', verificationStatus: 'reproduced', ...overrides };
}

function item(overrides: Partial<KnowledgeItem> = {}): KnowledgeItem {
  return {
    id: 'k',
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

const NOW = Date.parse('2026-06-01T00:00:00.000Z');

/** Rule 11 is applied at read time, so tier assertions pin the clock. */
const tierOfAt = (candidate: KnowledgeItem): number => tierOf(candidate, NOW);

describe('hybrid relevance', () => {
  it('uses a vector when present, and keeps the lexical ranking byte-identical without one', () => {
    const lexical = item({ id: 'lex', statement: 'alpha beta', topic: 't' });
    const semantic = item({ id: 'sem', statement: 'gamma delta', topic: 't' });
    const withoutVectors = buildRetrievalContext({ task: 'alpha' }, [lexical, semantic], NOW);
    expect(withoutVectors.items[0]?.item.id).toBe('lex');

    const withVectors = buildRetrievalContext({ task: 'alpha' }, [lexical, semantic], NOW, {
      cosine: (candidate) => (candidate.id === 'sem' ? 1 : 0),
    });
    expect(withVectors.items[0]?.item.id).toBe('sem');
  });
});

describe('nine-tier priority', () => {
  it('ranks current task, constraints and decisions ahead of weaker knowledge', () => {
    expect(tierOfAt(item({ scope: 'task' }))).toBe(1);
    expect(tierOfAt(item({ layer: 'project', status: 'project_knowledge', tags: ['constraint'] }))).toBe(2);
    expect(
      tierOfAt(
        item({
          layer: 'project',
          status: 'project_knowledge',
          decision: {
            decision: 'd',
            context: 'c',
            alternatives: [],
            reasoning: 'r',
            constraints: [],
            evidence: [],
            status: 'accepted',
          },
        }),
      ),
    ).toBe(3);
    expect(tierOfAt(item({ layer: 'project', status: 'project_knowledge' }))).toBe(4);
    expect(tierOfAt(item({ layer: 'global', status: 'global_knowledge', tags: ['security'] }))).toBe(5);
    expect(tierOfAt(item({ layer: 'global', status: 'global_knowledge' }))).toBe(6);
    expect(
      tierOfAt(
        item({
          layer: 'external',
          status: 'evidence',
          // External knowledge has a 90-day horizon, so a *current* source needs a recent check.
          lastVerifiedAt: '2026-05-01T00:00:00.000Z',
          provenance: prov({ externalRef: { url: 'https://x', authority: 'x' } }),
        }),
      ),
    ).toBe(7);
    expect(tierOfAt(item({ layer: 'working', confidence: 0.3 }))).toBe(8);
    expect(tierOfAt(item({ layer: 'working', confidence: 0.8 }))).toBe(9);
  });

  it('demotes an aged item at read time, without waiting for maintenance (B4)', () => {
    const aged = item({
      layer: 'project',
      status: 'project_knowledge',
      lastVerifiedAt: '2024-01-01T00:00:00.000Z', // project scope goes stale after 365 days
    });
    // `stale` is false on both, so only the read-time check can demote the aged one.
    expect(aged.stale).toBe(false);
    expect(tierOfAt(item({ layer: 'project', status: 'project_knowledge' }))).toBe(4);
    expect(tierOfAt(aged)).toBe(8);
  });

  it('emits sections in ascending tier order', () => {
    const corpus = [
      item({ id: 't1', scope: 'task', topic: 'a', statement: 'a' }),
      item({ id: 't2', layer: 'project', status: 'project_knowledge', tags: ['constraint'], topic: 'b', statement: 'b' }),
      item({ id: 't4', layer: 'project', status: 'project_knowledge', topic: 'c', statement: 'c' }),
      item({ id: 't5', layer: 'global', status: 'global_knowledge', tags: ['security'], topic: 'd', statement: 'd' }),
      item({ id: 't9', layer: 'working', confidence: 0.8, topic: 'e', statement: 'e' }),
    ];
    const context = buildRetrievalContext({ task: 'build auth' }, corpus);
    expect(context.sections.map((section) => section.tier)).toEqual([1, 2, 4, 5, 9]);
    expect(context.items[0]?.item.id).toBe('t1');
  });
});

describe('project overrides global', () => {
  it('shadows a global item that shares a project constraint topic', () => {
    const global = item({
      id: 'g',
      layer: 'global',
      status: 'global_knowledge',
      topic: 'db-choice',
      statement: 'A and B are both viable',
    });
    const constraint = item({
      id: 'c',
      layer: 'project',
      status: 'project_knowledge',
      topic: 'db-choice',
      statement: 'A is mandatory',
      tags: ['constraint'],
    });

    expect(resolveOverrides([global, constraint]).map((entry) => entry.id)).toEqual(['c']);

    const context = buildRetrievalContext({ task: 'pick a database' }, [global, constraint]);
    const ids = context.items.map((entry) => entry.item.id);
    expect(ids).toContain('c');
    expect(ids).not.toContain('g');
  });
});

describe('negative knowledge is first-class', () => {
  const failure = item({
    id: 'f',
    layer: 'project',
    status: 'project_knowledge',
    failure: {
      problem: 'duplicate charges',
      attempt: 'naive retry',
      result: 'two charges',
      rootCause: 'no idempotency key',
      conditions: 'on timeout',
      alternativeThatWorked: 'idempotency key',
      evidence: [],
    },
  });

  it('surfaces failed approaches in their own section', () => {
    const context = buildRetrievalContext({ task: 'retry logic', role: 'coding' }, [failure]);
    expect(context.negativeKnowledge.map((entry) => entry.item.id)).toEqual(['f']);
    expect(context.items.map((entry) => entry.item.id)).not.toContain('f');
  });

  it('can be turned off by a role profile', () => {
    const context = buildRetrievalContext({ task: 'survey', role: 'research' }, [failure]);
    expect(context.negativeKnowledge).toEqual([]);
  });
});

describe('role profiles', () => {
  it('biases tags per role', () => {
    expect(retrievalProfile('security').preferredTags).toContain('advisory');
    expect(retrievalProfile('security').externalOutranksInternal).toBe(true);
    expect(retrievalProfile('testing').preferredTags).toContain('regression');
    expect(retrievalProfile('default').preferredTags).toEqual([]);
  });

  it('ranks a preferred-tag item first within the same tier', () => {
    const withTag = item({
      id: 'x',
      layer: 'global',
      status: 'global_knowledge',
      tags: ['security', 'advisory'],
      topic: 'x',
      statement: 'x',
    });
    const without = item({
      id: 'y',
      layer: 'global',
      status: 'global_knowledge',
      tags: ['security'],
      topic: 'y',
      statement: 'y',
    });
    const context = buildRetrievalContext({ task: 'check advisories', role: 'security' }, [without, withTag]);
    expect(context.items[0]?.item.id).toBe('x');
  });
});

describe('minimization', () => {
  it('dedupes by content key', () => {
    const a = item({ id: 'a', layer: 'project', status: 'project_knowledge', topic: 't', statement: 'same lesson' });
    const b = item({ id: 'b', layer: 'project', status: 'project_knowledge', topic: 't', statement: 'SAME   lesson' });
    const context = buildRetrievalContext({ task: 'x' }, [a, b]);
    expect(context.items).toHaveLength(1);
    expect(context.omitted).toBe(1);
  });

  it('caps by maxItems and maxChars', () => {
    const many = Array.from({ length: 5 }, (_, index) =>
      item({ id: `i${index}`, layer: 'project', status: 'project_knowledge', topic: `t${index}`, statement: `s${index}` }),
    );
    expect(buildRetrievalContext({ task: 'x', maxItems: 2 }, many).items).toHaveLength(2);

    const long = item({ id: 'long', layer: 'project', status: 'project_knowledge', statement: 'x'.repeat(50) });
    expect(buildRetrievalContext({ task: 'x', maxChars: 10 }, [long]).items).toHaveLength(0);
  });
});

describe('retrieval feedback', () => {
  it('weights a borne-out lesson up and an ignored one down', () => {
    const used = item({ id: 'u', retrievalScore: 0.5 });
    const irrelevant = item({ id: 'i', retrievalScore: 0.5 });
    const updates = applyRetrievalFeedback([used, irrelevant], { usedItemIds: ['u'], success: true });

    expect(updates.find((entry) => entry.itemId === 'u')?.delta).toBeGreaterThan(0);
    expect(updates.find((entry) => entry.itemId === 'i')?.delta).toBeLessThan(0);
  });

  it('narrows a broad scope after repeated irrelevance', () => {
    // Start above the clamp floor so the decay is observable: with a score of 0 the previous
    // assertion (`retrievalScore === 0`) held whatever the delta was, and tested nothing.
    const weak = item({ id: 'w', retrievalScore: 0.05, scope: 'reusable' });
    const updates = applyRetrievalFeedback([weak], { usedItemIds: [], success: false });
    expect(updates[0]?.delta).toBe(-0.02);
    expect(updates[0]?.retrievalScore).toBeCloseTo(0.03, 6);
    expect(updates[0]?.scope).toBe('project');
  });
});

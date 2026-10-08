import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RUBRIC,
  HashingEmbedder,
  HeuristicExtractor,
  clusterByCosine,
  cosine,
  scoreAxes,
} from './index.js';
import type { RawDoc, SignalAxes } from './index.js';

describe('hashing embedder', () => {
  it('gives similar texts higher cosine similarity than unrelated ones', () => {
    const embedder = new HashingEmbedder();
    const a = embedder.embed('the dashboard is slow and confusing');
    const b = embedder.embed('the dashboard is slow to load');
    const c = embedder.embed('gdpr compliance requirements for invoices');
    expect(cosine(a, b)).toBeGreaterThan(cosine(a, c));
  });

  it('is deterministic', () => {
    const embedder = new HashingEmbedder(32);
    expect(embedder.embed('repeatable text')).toEqual(embedder.embed('repeatable text'));
  });
});

describe('clustering', () => {
  it('groups nearby vectors', () => {
    const vectors = [
      [1, 0],
      [1, 0],
      [0, 1],
    ];
    expect(clusterByCosine(vectors, 0.9)).toEqual([[0, 1], [2]]);
  });
});

describe('heuristic extractor', () => {
  it('classifies complaints and prices', () => {
    const doc: RawDoc = {
      id: 'd1',
      sourceId: 's1',
      url: 'https://example.com',
      contentHash: 'h',
      content: 'The export is slow and confusing.\nPricing is $20 per month.',
      fetchedAt: 0,
    };
    const records = new HeuristicExtractor().extract(doc);
    expect(records.map((record) => record.type)).toEqual(['complaint', 'price']);
  });
});

describe('rubric', () => {
  it('scores deterministically with versioned weights', () => {
    const axes: SignalAxes = { demand: 1, trendVelocity: 0.5, willingnessToPay: 0.5, incumbencyWeakness: 0 };
    const first = scoreAxes(axes, DEFAULT_RUBRIC);
    const second = scoreAxes(axes, DEFAULT_RUBRIC);
    expect(first).toBe(second);
    expect(first).toBeCloseTo(0.35 + 0.1 + 0.125, 6);
    expect(DEFAULT_RUBRIC.version).toBe('r1');
  });
});

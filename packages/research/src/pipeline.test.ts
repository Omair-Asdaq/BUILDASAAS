import { describe, expect, it } from 'vitest';
import { ResearchPipeline } from './index.js';
import type { Opportunity, Source, WebFetcher, WebFetchResult } from './index.js';

const CATEGORIES = ['market', 'industry', 'competitor', 'regulation', 'community', 'review', 'trend', 'job'] as const;

function sources(): Source[] {
  return CATEGORIES.map((category, index) => ({
    id: `s${index}`,
    category,
    url: `https://example.com/${category}`,
    reliability: 0.8,
  }));
}

function ok(body: string): WebFetchResult {
  return { ok: true, status: 200, contentType: 'text/plain', body };
}

const COMPLAINTS = [
  'The reporting dashboard is slow and confusing to use',
  'Reporting is slow and confusing for our finance team',
  'Manual invoice export is missing and frustrating',
];

/** Serves complaint text for every URL, with a scripted failure for retry tests. */
function fetcher(map: Record<string, () => WebFetchResult | Promise<WebFetchResult>>): WebFetcher {
  return {
    fetch: (url) => {
      const handler = map[url];
      return Promise.resolve(handler === undefined ? ok(COMPLAINTS.join('\n')) : handler());
    },
  };
}

const brief = {
  goal: 'Find underserved B2B finance pain',
  market: 'b2b-finance',
  geography: ['US'],
  timeframe: '12m',
  budgetUsd: 50,
};

describe('research pipeline', () => {
  it('ranks opportunities and passes the evidence gate', async () => {
    const pipeline = new ResearchPipeline({ fetcher: fetcher({}), clusterThreshold: 0.5, now: () => 1 });
    const result = await pipeline.run(brief, sources());

    expect(result.plan.budgetUsd).toBe(50);
    expect(result.plan.approved).toBe(false);
    expect(result.coverage).toHaveLength(8);
    expect(result.problems.length).toBeGreaterThan(0);
    expect(result.gate.evidenceComplete).toBe(true);
    expect(result.gate.unsourced).toBe(0);
    expect(result.opportunities[0]?.evidenceRefs.length).toBeGreaterThan(0);

    const scores = result.opportunities.map((opportunity) => opportunity.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(result.signals.every((signal) => signal.rubricVersion === 'r1')).toBe(true);
  });

  it('dedupes identical documents by content hash, and records the sources it dropped', async () => {
    const pipeline = new ResearchPipeline({ fetcher: fetcher({}), clusterThreshold: 0.5 });
    const { docs, deduped } = await pipeline.collect(sources());
    expect(docs).toHaveLength(1);
    // The other seven sources contributed nothing: they are reported, not dropped without trace.
    expect(deduped).toHaveLength(7);
    expect(deduped.map((source) => source.id)).toEqual(
      sources().slice(1).map((source) => source.id),
    );
  });

  it('retries a failing fetch before giving up', async () => {
    let attempts = 0;
    const flaky: WebFetcher = {
      fetch: () => {
        attempts += 1;
        if (attempts < 3) {
          return Promise.reject(new Error('network'));
        }
        return Promise.resolve(ok('The app is slow'));
      },
    };
    const pipeline = new ResearchPipeline({ fetcher: flaky, sleep: () => Promise.resolve(), retries: 3 });
    const { docs, failures } = await pipeline.collect([sources()[0] as Source]);
    expect(docs).toHaveLength(1);
    expect(failures).toHaveLength(0);
    expect(attempts).toBe(3);
  });

  it('fails when a fetcher swallows a per-request authorization refusal', async () => {
    const swallowing: WebFetcher = { fetch: async (_url, options) => {
      try { await options?.beforeRequest?.('https://denied.example/'); } catch { /* defective adapter */ }
      return ok('fixture');
    } };
    const pipeline = new ResearchPipeline({ fetcher: swallowing, beforeFetch: (url) => {
      if (url.includes('denied.example')) throw new Error('fixture denied');
    }, sleep: () => Promise.resolve() });
    await expect(pipeline.collect([sources()[0] as Source])).rejects.toThrow('fixture denied');
  });

  it('reports a source as failed after exhausting retries', async () => {
    const dead: WebFetcher = { fetch: () => Promise.resolve({ ok: false, status: 500, contentType: '', body: '' }) };
    const pipeline = new ResearchPipeline({ fetcher: dead, sleep: () => Promise.resolve(), retries: 1 });
    const { docs, failures } = await pipeline.collect([sources()[0] as Source]);
    expect(docs).toHaveLength(0);
    expect(failures).toHaveLength(1);
  });

  it('flags an opportunity whose evidence resolves to no harvested document', () => {
    const pipeline = new ResearchPipeline({ fetcher: fetcher({}) });
    const orphan: Opportunity = { id: 'o1', title: 'x', problemIds: [], score: 1, evidenceRefs: [] };
    const dangling: Opportunity = {
      ...orphan,
      id: 'o2',
      title: 'y',
      evidenceRefs: ['doc-that-was-never-harvested'],
    };

    // A ref that cites nothing is dropped from the claim, so the gate sees it as unsourced.
    const evidence = pipeline.packageEvidence([orphan, dangling], []);
    expect(evidence[0]?.claims[0]?.sourceRefs).toEqual([]);
    expect(evidence[1]?.claims[0]?.sourceRefs).toEqual([]);
    expect(pipeline.gate(evidence)).toEqual({ evidenceComplete: false, unsourced: 2 });
  });

  it('sources every claim with the documents the run actually harvested', async () => {
    const pipeline = new ResearchPipeline({ fetcher: fetcher({}), clusterThreshold: 0.5, now: () => 1 });
    const result = await pipeline.run(brief, sources());
    const harvested = new Set(result.docs.map((doc) => doc.id));

    expect(result.evidence).toHaveLength(result.opportunities.length);
    for (const bundle of result.evidence) {
      for (const claim of bundle.claims) {
        expect(claim.sourceRefs.length).toBeGreaterThan(0);
        expect(claim.sourceRefs.every((ref) => harvested.has(ref))).toBe(true);
      }
    }
    expect(result.gate).toEqual({ evidenceComplete: true, unsourced: 0 });
  });

  it('is reproducible for the same inputs', async () => {
    const run = () => new ResearchPipeline({ fetcher: fetcher({}), clusterThreshold: 0.5, now: () => 1 }).run(brief, sources());
    const first = await run();
    const second = await run();
    expect(first.opportunities.map((o) => [o.id, o.score])).toEqual(second.opportunities.map((o) => [o.id, o.score]));
  });
});

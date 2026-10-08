import { describe, expect, it } from 'vitest';
import { ResearchPipeline } from './index.js';
import type { Source, WebFetcher, WebFetchResult } from './index.js';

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

  it('dedupes identical documents by content hash', async () => {
    const pipeline = new ResearchPipeline({ fetcher: fetcher({}), clusterThreshold: 0.5 });
    const { docs } = await pipeline.collect(sources());
    expect(docs).toHaveLength(1);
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

  it('reports a source as failed after exhausting retries', async () => {
    const dead: WebFetcher = { fetch: () => Promise.resolve({ ok: false, status: 500, contentType: '', body: '' }) };
    const pipeline = new ResearchPipeline({ fetcher: dead, sleep: () => Promise.resolve(), retries: 1 });
    const { docs, failures } = await pipeline.collect([sources()[0] as Source]);
    expect(docs).toHaveLength(0);
    expect(failures).toHaveLength(1);
  });

  it('flags unsourced opportunities in the gate', () => {
    const pipeline = new ResearchPipeline({ fetcher: fetcher({}) });
    const gate = pipeline.gate([{ id: 'o1', title: 'x', problemIds: [], score: 1, evidenceRefs: [] }]);
    expect(gate).toEqual({ evidenceComplete: false, unsourced: 1 });
  });

  it('is reproducible for the same inputs', async () => {
    const run = () => new ResearchPipeline({ fetcher: fetcher({}), clusterThreshold: 0.5, now: () => 1 }).run(brief, sources());
    const first = await run();
    const second = await run();
    expect(first.opportunities.map((o) => [o.id, o.score])).toEqual(second.opportunities.map((o) => [o.id, o.score]));
  });
});

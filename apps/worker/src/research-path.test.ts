import { describe, expect, it } from 'vitest';

import { Tracer } from '@buildasaas/observability';
import { PolicyEngine } from '@buildasaas/policy';
import type { ExtractionModel, WebFetcher, WebFetchResult } from '@buildasaas/research';
import type { StageOutcome } from '@buildasaas/runtime';
import type { StageContext } from '@buildasaas/runtime';

import {
  RESEARCH_STAGES,
  createResearchHandlers,
  loadResearchConfig,
  parseResearchParams,
} from './research-path.js';

const PAGES: Record<string, string> = {
  'https://forum.example/invoicing':
    'Freelancers say invoicing is slow and manual.\nChasing late payments takes hours every week.',
  'https://reviews.example/acme':
    'Acme Billing costs $49 per month.\nInvoicing is slow and manual for small teams.',
};

function fetcher(pages: Record<string, string> = PAGES): WebFetcher & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    fetch: (url): Promise<WebFetchResult> => {
      asked.push(url);
      const body = pages[url];
      return Promise.resolve(
        body === undefined
          ? { ok: false, status: 0, contentType: '', body: 'robots.txt disallows /: not fetched' }
          : { ok: true, status: 200, contentType: 'text/plain', body },
      );
    },
  };
}

/** Quotes the page's own lines, so every record is supported — plus one fabrication, when asked. */
function model(fabricate = false): ExtractionModel {
  return {
    complete: ({ prompt }) => {
      if (prompt.includes('You group user complaints')) {
        // The two "slow and manual" complaints (numbered 1 and 3 in extraction order) are one problem.
        const numbered = [...prompt.matchAll(/^(\d+)\. (.*)$/gm)].map(
          (match) => [Number(match[1]), match[2] ?? ''] as const,
        );
        const same = numbered
          .filter(([, text]) => /slow and manual/i.test(text))
          .map(([index]) => index);
        return Promise.resolve({
          text: JSON.stringify({
            themes: [{ title: 'Invoicing is slow and manual.', members: same }],
          }),
        });
      }
      const records = [];
      if (prompt.toLowerCase().includes('invoicing is slow and manual')) {
        records.push({
          type: 'complaint',
          text: 'Invoicing is slow and manual.',
          quote: 'invoicing is slow and manual',
          confidence: 0.8,
        });
      }
      if (prompt.includes('Chasing late payments')) {
        records.push({
          type: 'complaint',
          text: 'Chasing late payments takes hours.',
          quote: 'Chasing late payments takes hours every week.',
          confidence: 0.7,
        });
      }
      if (prompt.includes('$49')) {
        records.push({
          type: 'price',
          text: 'Acme Billing is $49/month.',
          quote: 'Acme Billing costs $49 per month.',
          confidence: 0.9,
        });
      }
      if (fabricate) {
        records.push({
          type: 'complaint',
          text: 'Users hate the mobile app.',
          quote: 'the mobile app crashes constantly',
          confidence: 0.9,
        });
      }
      return Promise.resolve({ text: JSON.stringify({ records }) });
    },
  };
}

const params = {
  goal: 'Find pains in small-business invoicing',
  market: 'invoicing software',
  geography: ['EU'],
  sources: [
    { url: 'https://forum.example/invoicing', category: 'community' },
    { url: 'https://reviews.example/acme', category: 'review' },
  ],
};

function context(
  runId: string,
  stageKey: string,
  runParams: Record<string, unknown> = params,
): StageContext {
  return {
    runId,
    stageKey,
    params: runParams,
    span: new Tracer().startTrace(runId).root(stageKey),
  };
}

const allowWeb = new PolicyEngine({ allowedActions: ['web_fetch'] });

describe('the research path', () => {
  it('runs scope → collect → normalize → score and names a source for every ranked problem', async () => {
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: fetcher(), model: model(), policy: allowWeb },
    );
    const details: string[] = [];
    for (const stage of RESEARCH_STAGES) {
      details.push((await handlers[stage].run(context('run-r', stage))).detail);
    }
    const [scope, collect, normalize, score] = details;

    expect(scope).toContain('2 source(s) covering 2 of 8 categories (community, review)');
    expect(scope).toContain('the coverage gate is not met');
    expect(collect).toContain('Read 2 of 2 source(s).');
    expect(normalize).toContain(
      '4 evidence record(s), each backed by a verbatim quote: complaint 3, price 1',
    );
    // The shared pain, read on two sites, ranks first and names both.
    expect(score).toMatch(/1\. Invoicing is slow and manual\.\n {3}score [\d.]+ · 2 mention\(s\)/);
    expect(score).toContain('Grouped by the model over verified complaints.');
    expect(score).toContain('“invoicing is slow and manual”');
    expect(score).toContain(
      'sources: https://forum.example/invoicing, https://reviews.example/acme',
    );
    expect(score).toContain(
      'Gate: every claim is backed by at least one source that was actually read.',
    );
  });

  it('falls back to word-count clustering, and says so, when the model cannot group', async () => {
    const extractOnly: ExtractionModel = {
      complete: (request) =>
        request.prompt.includes('You group user complaints')
          ? Promise.resolve({ text: 'cannot help' })
          : model().complete(request),
    };
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: fetcher(), model: extractOnly, policy: allowWeb },
    );
    const score = (await handlers.score.run(context('run-fb', 'score'))).detail;
    expect(score).toMatch(
      /Model grouping failed \(the clustering model returned no JSON object\); fell back/,
    );
  });

  it('drops a record whose quote is not on the page, and says how many', async () => {
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: fetcher(), model: model(true), policy: allowWeb },
    );
    const detail = (await handlers.normalize.run(context('run-f', 'normalize'))).detail;
    expect(detail).toContain('2 record(s) dropped because their quote was not in the page');
    expect(detail).not.toContain('mobile app');
  });

  it('fails, naming the cause, when extraction failed for every page — not "no complaints found"', async () => {
    const broken: ExtractionModel = {
      complete: () =>
        Promise.reject(
          new Error('all providers failed: openai (The operation was aborted due to timeout)'),
        ),
    };
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: fetcher(), model: broken, policy: allowWeb },
    );
    const error = await handlers.normalize
      .run(context('run-x', 'normalize'))
      .catch((caught: unknown) => caught);

    expect((error as StageOutcome).outcome).toBe('failed');
    expect((error as StageOutcome).message).toMatch(
      /extraction failed for every source — .*aborted due to timeout/,
    );
  });

  it('fetches nothing unless the operator allowed web_fetch', async () => {
    const web = fetcher();
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: web, model: model(), policy: new PolicyEngine({ allowedActions: [] }) },
    );
    const error = await handlers.collect
      .run(context('run-p', 'collect'))
      .catch((caught: unknown) => caught);

    expect((error as StageOutcome).outcome).toBe('failed');
    expect((error as StageOutcome).message).toMatch(
      /policy deny for web_fetch on web:forum\.example/,
    );
    expect(web.asked).toHaveLength(0);
  });

  it('reports an unreadable source with its reason, and fails only when nothing could be read', async () => {
    const partial = createResearchHandlers(
      { maxSources: 12 },
      {
        fetcher: fetcher({
          'https://forum.example/invoicing': PAGES['https://forum.example/invoicing'] ?? '',
        }),
        model: model(),
        policy: allowWeb,
      },
    );
    const detail = (await partial.collect.run(context('run-1', 'collect'))).detail;
    expect(detail).toContain(
      '✗ https://reviews.example/acme — robots.txt disallows /: not fetched',
    );

    const none = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: fetcher({}), model: model(), policy: allowWeb },
    );
    const error = await none.collect
      .run(context('run-2', 'collect'))
      .catch((caught: unknown) => caught);
    expect((error as StageOutcome).message).toMatch(/no source could be read/);
  });

  it('recomputes what a later stage needs when the session is gone (a redelivered run)', async () => {
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: fetcher(), model: model(), policy: allowWeb },
    );
    const score = (await handlers.score.run(context('run-fresh', 'score'))).detail;
    expect(score).toContain('Invoicing is slow and manual.');
  });
});

describe('research parameters', () => {
  it('refuses a request it cannot run, naming what is wrong', () => {
    expect(() => parseResearchParams({ ...params, goal: ' ' }, 12)).toThrow(/params\.goal/);
    expect(() =>
      parseResearchParams({ ...params, sources: [{ url: 'http://x.example' }] }, 12),
    ).toThrow(/needs an https url/);
    expect(() => parseResearchParams(params, 1)).toThrow(/at most 1 per run/);
    expect(() => parseResearchParams({ ...params, sources: [] }, 12)).toThrow(/at least one/);
  });

  it('defaults an unknown category rather than refusing the source', () => {
    const parsed = parseResearchParams(
      { ...params, sources: [{ url: 'https://a.example', category: 'blog' }] },
      12,
    );
    expect(parsed.sources[0]?.category).toBe('market');
  });
});

describe('research configuration', () => {
  it('registers nothing unless RESEARCH_PATH=1, and refuses a bad source limit', () => {
    expect(loadResearchConfig({})).toBeUndefined();
    expect(loadResearchConfig({ RESEARCH_PATH: '1' })).toEqual({ maxSources: 12 });
    expect(loadResearchConfig({ RESEARCH_PATH: '1', RESEARCH_MAX_SOURCES: '5' })).toEqual({
      maxSources: 5,
    });
    expect(() => loadResearchConfig({ RESEARCH_PATH: '1', RESEARCH_MAX_SOURCES: '0' })).toThrow(
      /RESEARCH_MAX_SOURCES/,
    );
  });
});

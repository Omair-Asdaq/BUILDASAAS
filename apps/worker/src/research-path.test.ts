import { describe, expect, it } from 'vitest';

import { Tracer } from '@buildasaas/observability';
import { PolicyEngine } from '@buildasaas/policy';
import type { KnowledgeItem, Observation } from '@buildasaas/memory';
import type { ExtractionModel, SearchCandidate, SearchProvider, WebFetcher, WebFetchResult } from '@buildasaas/research';
import { InMemoryArtifactStore } from '@buildasaas/runtime';
import type { StageOutcome } from '@buildasaas/runtime';
import type { StageContext } from '@buildasaas/runtime';

import {
  RESEARCH_CONCEPT_STAGE,
  RESEARCH_PLAN_GATE,
  RESEARCH_SCOPE_GATE,
  RESEARCH_SPEC_STAGE,
  RESEARCH_STAGES,
  createResearchHandlers,
  loadResearchConfig,
  parseResearchParams,
} from './research-path.js';
import type { ResearchWorkerConfig } from './research-path.js';
import { briefDigest } from './adopted-scope.js';
import { AGENT_PATH_STAGES } from './agent-path.js';
import type { ScopeAdoption } from './adopted-scope.js';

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

/** The worker's research config as `RESEARCH_PATH=1` with defaults would load it. */
function researchConfig(): ResearchWorkerConfig {
  return {
    maxSources: 12,
    provider: 'auto',
    searchApiKey: null,
    allowSearchFallback: true,
    duckduckgoEnabled: true,
    timeframe: '',
    includeDomains: [],
    excludeDomains: [],
    maxQueries: 8,
    maxRounds: 2,
    perHost: 2,
    artifactsRoot: null,
  };
}

describe('the no-research switch', () => {
  // The ablation itself is applied at the run builder (`productStages(..., { research: false })`): the
  // research stages are never scheduled, so there is nothing to refuse mid-run. This only proves the
  // worker's environment switch is parsed strictly.
  it('loads RESEARCH_ENABLED=0 as the switch and refuses anything but 0 or 1', () => {
    expect(loadResearchConfig({ RESEARCH_PATH: '1', RESEARCH_ENABLED: '0' })?.enabled).toBe(false);
    expect(loadResearchConfig({ RESEARCH_PATH: '1' })?.enabled).toBe(true);
    expect(loadResearchConfig({ RESEARCH_PATH: '1', RESEARCH_ENABLED: '1' })?.enabled).toBe(true);
    expect(() => loadResearchConfig({ RESEARCH_PATH: '1', RESEARCH_ENABLED: 'yes' })).toThrow(/RESEARCH_ENABLED/);
  });
});

describe('the research path', () => {
  it('runs scope → discover → collect → normalize → score and names a source for every ranked problem', async () => {
    const handlers = createResearchHandlers(
      researchConfig(),
      { fetcher: fetcher(), model: model(), policy: allowWeb },
    );
    const details: string[] = [];
    for (const stage of RESEARCH_STAGES) {
      details.push((await handlers[stage].run(context('run-r', stage))).detail);
    }
    const [scope, discover, collect, normalize, score] = details;
    // A supplied-only run never searches: `discover` records the list it was given.
    expect(discover).toContain('2 source(s) supplied by the operator');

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

  it('records each ranked problem in memory as an unverified discovery with its quotes and sources', async () => {
    const observed: Observation[] = [];
    const handlers = createResearchHandlers(
      researchConfig(),
      {
        fetcher: fetcher(),
        model: model(),
        policy: allowWeb,
        now: () => Date.parse('2026-10-17T00:00:00.000Z'),
        knowledge: {
          observe: (input) => {
            observed.push(input);
            return Promise.resolve({} as KnowledgeItem);
          },
        },
      },
    );
    let score = '';
    for (const stage of RESEARCH_STAGES) {
      score = (await handlers[stage].run(context('run-k', stage, { ...params, projectId: 'p-1' })))
        .detail;
    }

    expect(score).toContain('Recorded 2 finding(s) in memory as unverified discoveries');
    expect(observed[0]).toMatchObject({
      kind: 'discovery',
      scope: 'project',
      projectId: 'p-1',
      topic: 'research:invoicing software',
      provenance: {
        source: 'research-run:run-k',
        verificationStatus: 'unverified',
        externalRef: { url: 'https://forum.example/invoicing', authority: 'forum.example' },
      },
    });
    expect(observed[0]?.statement).toContain('users report "Invoicing is slow and manual."');
    expect(observed[0]?.evidence?.map((item) => item.summary)).toEqual(
      expect.arrayContaining(['https://forum.example/invoicing', 'https://reviews.example/acme']),
    );
    expect(observed[0]?.evidence?.every((item) => item.trustLabel === 'untrusted')).toBe(true);
  });

  it('reports a finding it could not record without failing the research', async () => {
    const handlers = createResearchHandlers(
      researchConfig(),
      {
        fetcher: fetcher(),
        model: model(),
        policy: allowWeb,
        knowledge: { observe: () => Promise.reject(new Error('database unavailable')) },
      },
    );
    let score = '';
    for (const stage of RESEARCH_STAGES) {
      score = (await handlers[stage].run(context('run-f', stage))).detail;
    }
    expect(score).toContain('Recorded 0 finding(s)');
    expect(score).toContain('2 could not be recorded: database unavailable');
  });

  it('falls back to word-count clustering, and says so, when the model cannot group', async () => {
    const extractOnly: ExtractionModel = {
      complete: (request) =>
        request.prompt.includes('You group user complaints')
          ? Promise.resolve({ text: 'cannot help' })
          : model().complete(request),
    };
    const handlers = createResearchHandlers(
      researchConfig(),
      { fetcher: fetcher(), model: extractOnly, policy: allowWeb },
    );
    const score = (await handlers.score.run(context('run-fb', 'score'))).detail;
    expect(score).toMatch(
      /Model grouping failed \(the clustering model returned no JSON object\); fell back/,
    );
  });

  it('drops a record whose quote is not on the page, and says how many', async () => {
    const handlers = createResearchHandlers(
      researchConfig(),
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
      researchConfig(),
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
      researchConfig(),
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
      researchConfig(),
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
      researchConfig(),
      { fetcher: fetcher({}), model: model(), policy: allowWeb },
    );
    const error = await none.collect
      .run(context('run-2', 'collect'))
      .catch((caught: unknown) => caught);
    expect((error as StageOutcome).message).toMatch(/no source could be read/);
  });

  it('recomputes what a later stage needs when the session is gone (a redelivered run)', async () => {
    const handlers = createResearchHandlers(
      researchConfig(),
      { fetcher: fetcher(), model: model(), policy: allowWeb },
    );
    const score = (await handlers.score.run(context('run-fresh', 'score'))).detail;
    expect(score).toContain('Invoicing is slow and manual.');
  });

  it('holds the research plan for human approval before collection when an inbox is wired', async () => {
    const raised: { gateKey: string; operations: string[]; evidence?: string[] }[] = [];
    const approving = createResearchHandlers(researchConfig(), {
      fetcher: fetcher(),
      model: model(),
      policy: allowWeb,
      approvals: {
        raise: (input) => {
          raised.push(input);
          return Promise.resolve({ record: { outcome: 'approved' } });
        },
      },
    });
    const approved = (await approving.scope.run(context('run-plan-a', 'scope'))).detail;
    expect(raised).toHaveLength(1);
    expect(raised[0]?.gateKey).toBe(RESEARCH_PLAN_GATE);
    expect(raised[0]?.operations[0]).toContain('collect sources for "invoicing software"');
    expect(approved).toContain('Scope approved by an operator before collection.');

    const denying = createResearchHandlers(researchConfig(), {
      fetcher: fetcher(),
      model: model(),
      policy: allowWeb,
      approvals: { raise: () => Promise.resolve({ record: { outcome: 'denied' } }) },
    });
    const denied = await denying.scope
      .run(context('run-plan-d', 'scope'))
      .then(() => null)
      .catch((caught: unknown) => caught);
    expect((denied as StageOutcome).outcome).toBe('failed');
    expect((denied as StageOutcome).message).toMatch(/denied by an operator; no source was collected/);

    // With no inbox the scope proceeds but says plainly that no human held it.
    const without = createResearchHandlers(researchConfig(), {
      fetcher: fetcher(),
      model: model(),
      policy: allowWeb,
    });
    const detail = (await without.scope.run(context('run-plan-n', 'scope'))).detail;
    expect(detail).toContain('Scope NOT held for human approval');
  });
});

describe('a build scope drafted from the research (Phase 4)', () => {
  /** The extraction fake, plus a spec draft that answers the drafting prompt with `reply`. */
  function drafting(reply: unknown): ExtractionModel {
    const base = model();
    return {
      complete: (request) =>
        request.prompt.includes('You turn one researched user problem')
          ? Promise.resolve({ text: JSON.stringify(reply) })
          : base.complete(request),
    };
  }
  const draft = {
    title: 'Quick invoices',
    users: 'freelancers',
    requirements: [
      { text: 'Create an invoice from a saved client in one step.', evidence: [1] },
      { text: 'Add a crypto wallet.', evidence: [] },
    ],
    outOfScope: ['payroll'],
  };
  type Raised = { gateKey: string; stageId: string; operations: string[]; evidence?: string[] };
  const inbox = (outcome: 'approved' | 'denied') => {
    const raised: Raised[] = [];
    return {
      raised,
      raise: (input: Raised) => {
        raised.push(input);
        return Promise.resolve({ record: { outcome } });
      },
    };
  };
  const specify = (handlers: ReturnType<typeof createResearchHandlers>, runId: string) =>
    handlers[RESEARCH_SPEC_STAGE].run(context(runId, RESEARCH_SPEC_STAGE));

  it('generates, filters, scores and selects a concept from the ranked problems', async () => {
    const handlers = createResearchHandlers(
      researchConfig(),
      { fetcher: fetcher(), model: model(), policy: allowWeb },
    );
    const { detail } = await handlers[RESEARCH_CONCEPT_STAGE].run(
      context('run-c', RESEARCH_CONCEPT_STAGE),
    );
    expect(detail).toMatch(/\d+ candidate concept\(s\), \d+ filtered out, \d+ scored\./);
    expect(detail).toContain('Selected concept:');
    expect(detail).toContain('Concept gate:');
    expect(detail).toContain('reported, not verification');
  });

  it('drafts a brief whose every requirement cites the research, and adopts it only when approved', async () => {
    const approvals = inbox('approved');
    const handlers = createResearchHandlers(
      researchConfig(),
      { fetcher: fetcher(), model: drafting(draft), policy: allowWeb, approvals },
    );
    const { detail } = await specify(handlers, 'run-s');

    expect(detail).toContain('Scope approved by an operator, but this worker records no scopes');
    expect(detail).toContain('1 drafted requirement(s) cited no verified quote and were dropped.');
    expect(detail).toContain('# Quick invoices');
    expect(detail).toContain('1. Create an invoice from a saved client in one step.');
    expect(detail).toMatch(
      /Evidence: \u201c[^\u201d]*slow and manual[^\u201d]*\u201d \(https:\/\/[a-z.]+\/[a-z]+\)/,
    );
    expect(detail).not.toContain('crypto');
    // Concept is a real step in the chain: the selected concept is in the approved brief.
    expect(detail).toContain('## Concept');
    expect(detail).toContain('Selected from');
    // Specification → architecture: the approved brief carries a deterministic architecture scaffold, and
    // its gate is reported as a plan, never credited as verification.
    expect(detail).toContain('## Architecture (deterministic scaffold');
    expect(detail).toContain('Components:');
    expect(detail).toContain('Endpoints:');
    expect(detail).toMatch(/Architecture gate: (every check passes over the scaffold|NOT met)/);
    expect(approvals.raised).toHaveLength(1);
    expect(approvals.raised[0]).toMatchObject({ gateKey: RESEARCH_SCOPE_GATE, stageId: 'specify' });
    expect(approvals.raised[0]?.operations[0]).toContain('adopt "Quick invoices"');
    expect(approvals.raised[0]?.evidence?.[0]).toContain('# Quick invoices');
    // The architecture a build adopts is inside the exact text the operator approved.
    expect(approvals.raised[0]?.evidence?.[0]).toContain('## Architecture (deterministic scaffold');
  });

  it('records the approved brief so a build can adopt exactly it, and nothing when declined', async () => {
    const approvals = inbox('approved');
    const artifacts = new InMemoryArtifactStore();
    const adopted: ScopeAdoption[] = [];
    const scopes = {
      adopt: (adoption: ScopeAdoption) => {
        adopted.push(adoption);
        return Promise.resolve();
      },
    };
    const handlers = createResearchHandlers(
      researchConfig(),
      {
        fetcher: fetcher(),
        model: drafting(draft),
        policy: allowWeb,
        approvals,
        scopes,
        artifacts,
      },
    );
    const { detail } = await specify(handlers, 'run-a');

    expect(detail).toContain('Scope approved by an operator and adopted');
    expect(adopted).toHaveLength(1);
    const operation = approvals.raised[0]?.operations[0] ?? '';
    // The operation the operator approved is the one recorded, and it names this brief's digest.
    expect(adopted[0]?.operation).toBe(operation);
    expect(operation).toContain(`sha256:${briefDigest(adopted[0]?.brief ?? '').slice(0, 16)}`);
    expect(adopted[0]?.brief).toBe(approvals.raised[0]?.evidence?.[0]);

    // The provenance chain is recorded machine-readably, not only in the brief's prose: the same
    // research run, the concept, the requirement ids, the architecture over those ids, and the digest
    // of the exact brief the operator approved.
    const handoff = await artifacts.latest('run-a', 'product-handoff');
    expect(handoff).not.toBeNull();
    expect(handoff?.researchRunId).toBe('run-a');
    expect(handoff?.briefDigest).toBe(briefDigest(adopted[0]?.brief ?? ''));
    expect(handoff?.operation).toBe(operation);
    expect(handoff?.opportunityIds.length).toBeGreaterThan(0);
    if (handoff?.concept !== null && handoff?.concept !== undefined) {
      expect(handoff.opportunityIds).toContain(handoff.concept.opportunityId);
      expect(handoff.concept.tamUsd).toBeGreaterThan(0);
    }
    const requirementIds = handoff?.requirements.map((requirement) => requirement.id) ?? [];
    expect(requirementIds.length).toBeGreaterThan(0);
    expect(new Set(requirementIds).size).toBe(requirementIds.length);
    expect(handoff?.architecture.requirementIds).toEqual(requirementIds);
    expect(handoff?.architecture.componentIds.length).toBeGreaterThan(0);
    // Every requirement in the chain cites at least one verified source URL.
    expect(handoff?.requirements.every((requirement) => requirement.evidenceUrls.length > 0)).toBe(
      true,
    );

    const declinedAdoptions: ScopeAdoption[] = [];
    const declined = createResearchHandlers(
      researchConfig(),
      {
        fetcher: fetcher(),
        model: drafting(draft),
        policy: allowWeb,
        approvals: inbox('denied'),
        scopes: {
          adopt: (adoption: ScopeAdoption) => {
            declinedAdoptions.push(adoption);
            return Promise.resolve();
          },
        },
      },
    );
    await specify(declined, 'run-b').catch(() => undefined);
    expect(declinedAdoptions).toHaveLength(0);
  });

  it('leaves the scope unapproved without an inbox, and failed when an operator declines it', async () => {
    const without = createResearchHandlers(
      researchConfig(),
      { fetcher: fetcher(), model: drafting(draft), policy: allowWeb },
    );
    const unresolved = await specify(without, 'run-n').catch((caught: unknown) => caught);
    expect((unresolved as StageOutcome).outcome).toBe('unresolved');
    expect((unresolved as StageOutcome).message).toContain('NOT approved');

    const declined = createResearchHandlers(
      researchConfig(),
      { fetcher: fetcher(), model: drafting(draft), policy: allowWeb, approvals: inbox('denied') },
    );
    const failed = await specify(declined, 'run-d').catch((caught: unknown) => caught);
    expect((failed as StageOutcome).outcome).toBe('failed');
    expect((failed as StageOutcome).message).toContain('not approved (denied)');
  });

  it('raises nothing when the draft cites no verified quote', async () => {
    const approvals = inbox('approved');
    const handlers = createResearchHandlers(
      researchConfig(),
      {
        fetcher: fetcher(),
        model: drafting({ title: 'x', requirements: [{ text: 'Invented.', evidence: [42] }] }),
        policy: allowWeb,
        approvals,
      },
    );
    const failed = await specify(handlers, 'run-x').catch((caught: unknown) => caught);
    expect((failed as StageOutcome).outcome).toBe('failed');
    expect((failed as StageOutcome).message).toContain('cited no quote the research verified');
    expect(approvals.raised).toHaveLength(0);
  });
});

describe('autonomous source discovery', () => {
  const allowWebSearch = new PolicyEngine({ allowedActions: ['web_fetch', 'web_search'] });
  const autoParams = {
    goal: 'Find pains in small-business invoicing',
    market: 'invoicing software',
    discovery: { mode: 'auto' as const },
  };
  const results: SearchCandidate[] = [
    {
      url: 'https://forum.example/invoicing',
      title: 'Invoicing is slow and manual',
      snippet: 'snippet text is never evidence',
      provider: 'duckduckgo',
      query: 'invoicing',
      category: 'community',
      rank: 1,
    },
    {
      url: 'https://reviews.example/acme',
      title: 'Acme Billing review',
      snippet: 'snippet text is never evidence',
      provider: 'duckduckgo',
      query: 'invoicing reviews',
      category: 'review',
      rank: 2,
    },
    {
      url: 'https://spam.example/x',
      title: 'Excluded by the domain filter',
      snippet: '',
      provider: 'duckduckgo',
      query: 'invoicing',
      category: 'market',
      rank: 3,
    },
  ];

  function provider(candidates: SearchCandidate[] = results): SearchProvider & { asked: number } {
    const state = { asked: 0 };
    return {
      name: 'duckduckgo',
      get asked() {
        return state.asked;
      },
      search: () => {
        state.asked += 1;
        // A fresh copy per query, as a real provider returns: the same page found twice is two results.
        return Promise.resolve(candidates.map((entry) => ({ ...entry })));
      },
    };
  }

  it('plans queries, searches, filters, and freezes the record before fetching', async () => {
    const artifacts = new InMemoryArtifactStore();
    const search = provider();
    const handlers = createResearchHandlers(
      { ...researchConfig(), excludeDomains: ['spam.example'] },
      {
        fetcher: fetcher(),
        model: model(),
        policy: allowWebSearch,
        artifacts,
        searchProviders: [search],
      },
    );
    const detail = (await handlers.discover.run(context('run-d', 'discover', autoParams))).detail;
    expect(search.asked).toBeGreaterThan(0);
    expect(detail).toContain('Mode: auto · provider: duckduckgo');
    expect(detail).toContain('query(ies):');
    expect(detail).toContain('[community]');
    expect(detail).toContain('2 source(s) included');
    expect(detail).toContain('its domain is excluded (spam.example)');

    const frozen = await artifacts.latest('run-d', 'research-discovery');
    expect(frozen?.queries.length).toBeGreaterThan(0);
    expect(frozen?.sources.map((source) => source.url)).toEqual([
      'https://forum.example/invoicing',
      'https://reviews.example/acme',
    ]);
    expect(frozen?.candidates.some((entry) => entry.status === 'excluded')).toBe(true);
    // Search snippets are ranked, never quoted: the record keeps no excerpt as evidence.
    expect(frozen?.sources.every((source) => source.url.startsWith('https://'))).toBe(true);
  });

  it('redelivers discover idempotently and never searches again in collect', async () => {
    const artifacts = new InMemoryArtifactStore();
    const search = provider();
    const first = createResearchHandlers(
      { ...researchConfig(), excludeDomains: ['spam.example'] },
      { fetcher: fetcher(), model: model(), policy: allowWebSearch, artifacts, searchProviders: [search] },
    );
    await first.discover.run(context('run-r', 'discover', autoParams));
    const askedAfterDiscovery = search.asked;

    // A second delivery of `discover` reads the record.
    const again = await first.discover.run(context('run-r', 'discover', autoParams));
    expect(again.detail).toContain('already recorded');
    expect(search.asked).toBe(askedAfterDiscovery);

    // A lost session: new handlers, no search provider at all. `collect` must succeed from the record.
    const resumed = createResearchHandlers(
      { ...researchConfig(), excludeDomains: ['spam.example'] },
      {
        fetcher: fetcher(),
        model: model(),
        policy: allowWebSearch,
        artifacts,
        searchProviders: [
          {
            name: 'duckduckgo',
            search: () => Promise.reject(new Error('collect must never search')),
          },
        ],
      },
    );
    const collected = await resumed.collect.run(context('run-r', 'collect', autoParams));
    expect(collected.detail).toContain('Read 2 of 2 source(s).');
  });

  it('fails a collect whose discovery record is missing rather than searching again', async () => {
    const handlers = createResearchHandlers(researchConfig(), {
      fetcher: fetcher(),
      model: model(),
      policy: allowWebSearch,
      artifacts: new InMemoryArtifactStore(),
      searchProviders: [
        { name: 'duckduckgo', search: () => Promise.reject(new Error('must not search')) },
      ],
    });
    const error = await handlers.collect
      .run(context('run-missing', 'collect', autoParams))
      .catch((caught: unknown) => caught);
    expect((error as StageOutcome).outcome).toBe('failed');
    expect((error as StageOutcome).message).toMatch(/discovery record for this run is missing/);
  });

  it('fails honestly, naming the provider error, when nothing could be found', async () => {
    const handlers = createResearchHandlers(researchConfig(), {
      fetcher: fetcher(),
      model: model(),
      policy: allowWebSearch,
      artifacts: new InMemoryArtifactStore(),
      searchProviders: [
        { name: 'duckduckgo', search: () => Promise.reject(new Error('DuckDuckGo returned a bot challenge')) },
      ],
    });
    const error = await handlers.discover
      .run(context('run-none', 'discover', autoParams))
      .catch((caught: unknown) => caught);
    expect((error as StageOutcome).outcome).toBe('failed');
    expect((error as StageOutcome).message).toMatch(/found no source that could be fetched/);
    expect((error as StageOutcome).message).toMatch(/bot challenge/);
  });

  it('refuses to search when the operator did not allow web_search', async () => {
    let searched = 0;
    const handlers = createResearchHandlers(researchConfig(), {
      fetcher: fetcher(),
      model: model(),
      policy: new PolicyEngine({ allowedActions: ['web_fetch'] }),
      artifacts: new InMemoryArtifactStore(),
      searchProviders: [
        {
          name: 'duckduckgo',
          search: () => {
            searched += 1;
            return Promise.resolve(results);
          },
        },
      ],
    });
    const error = await handlers.discover
      .run(context('run-policy', 'discover', autoParams))
      .catch((caught: unknown) => caught);
    expect((error as StageOutcome).message).toMatch(/policy deny for web_search on web:/);
    expect(searched).toBe(0);
  });

  it('writes the report the Sources tab reads, with failed sources and their reasons', async () => {
    const artifacts = new InMemoryArtifactStore();
    const handlers = createResearchHandlers(
      { ...researchConfig(), excludeDomains: ['spam.example'] },
      {
        fetcher: fetcher({
          'https://forum.example/invoicing': PAGES['https://forum.example/invoicing'] ?? '',
        }),
        model: model(),
        policy: allowWebSearch,
        artifacts,
        searchProviders: [provider()],
      },
    );
    for (const stage of RESEARCH_STAGES) {
      await handlers[stage].run(context('run-report', stage, autoParams));
    }
    const report = await artifacts.latest('run-report', 'research-report');
    expect(report).not.toBeNull();
    expect(report?.sources.map((source) => source.outcome)).toEqual(['read', 'failed']);
    expect(report?.sources[1]?.reason).toMatch(/robots\.txt disallows/);
    expect(report?.findings[0]?.title).toContain('Invoicing is slow and manual');
    expect(report?.findings[0]?.quotes[0]?.quote).toBe('invoicing is slow and manual');
  });

  it('admits each finding against the evidence rules and records its admission depth', async () => {
    const observed: Observation[] = [];
    const handlers = createResearchHandlers(researchConfig(), {
      fetcher: fetcher(),
      model: model(),
      policy: allowWeb,
      now: () => Date.parse('2026-10-17T00:00:00.000Z'),
      knowledge: {
        observe: (input) => {
          observed.push(input);
          return Promise.resolve({} as KnowledgeItem);
        },
      },
    });
    let score = '';
    for (const stage of RESEARCH_STAGES) {
      score = (await handlers[stage].run(context('run-admit', stage, { ...params, projectId: 'p-1' }))).detail;
    }
    // Both findings rest on pages the run read, so both are admitted and the detail names the depth.
    expect(score).toContain('2 admitted by the evidence rules');
    expect(score).toContain('corroborated across distinct hosts');
    // Freshness is recorded as the weaker retrieval basis, so it is never presented as a declared date.
    expect(score).toContain('freshness basis: retrieved');
    const item = observed[0];
    expect(item?.tags).toEqual(
      expect.arrayContaining(['admission:corroborated', 'freshness:retrieved', 'fresh-sources:2']),
    );
    // Confidence reflects admission depth.
    expect(item?.confidence).toBe(0.7);
  });

  it('fails the score stage rather than reporting a sourced list when every citation is stale', async () => {
    // The pages are read at time T (the injected clock), so a `now` more than the 180-day admission
    // horizon later makes every citation stale. A finding whose only citations have expired is refused,
    // and the stage fails instead of writing it or reporting the list as sourced.
    let clock = Date.parse('2026-10-17T00:00:00.000Z');
    const handlers = createResearchHandlers(researchConfig(), {
      fetcher: fetcher(),
      model: model(),
      policy: allowWeb,
      now: () => clock,
      knowledge: { observe: () => Promise.resolve({} as KnowledgeItem) },
    });
    const session = { ...params, projectId: 'p-1' };
    for (const stage of ['scope', 'discover', 'collect', 'normalize'] as const) {
      await handlers[stage].run(context('run-stale', stage, session));
    }
    // Advance 200 days between the fetch and the scoring, so the retrieval-time citations expire.
    clock += 200 * 24 * 60 * 60 * 1000;
    const error = await handlers.score
      .run(context('run-stale', 'score', session))
      .then(() => null)
      .catch((caught: unknown) => caught);
    expect((error as StageOutcome).message).toMatch(/no ranked problem passed the evidence rules/);
  });

  it('records a corroborated finding as project knowledge through promote when the port offers it', async () => {
    const promoted: { item: KnowledgeItem; target: string }[] = [];
    const handlers = createResearchHandlers(researchConfig(), {
      fetcher: fetcher(),
      model: model(),
      policy: allowWeb,
      now: () => Date.parse('2026-10-17T00:00:00.000Z'),
      knowledge: {
        observe: () => Promise.resolve({ id: 'k1' } as KnowledgeItem),
        promote: (item, target) => {
          promoted.push({ item, target });
          return Promise.resolve({ ...item, status: 'project_knowledge' } as KnowledgeItem);
        },
      },
    });
    let score = '';
    for (const stage of RESEARCH_STAGES) {
      score = (await handlers[stage].run(context('run-promote', stage, { ...params, projectId: 'p-1' }))).detail;
    }
    expect(promoted.length).toBeGreaterThan(0);
    expect(promoted[0]?.target).toBe('project_knowledge');
    expect(score).toContain('promoted to project knowledge');
  });
});

describe('a product run has a handler for every stage it plans', () => {
  it('is covered by the research path and the agent path together', () => {
    // The `product` sequence (contracts `productStages`, orchestrator `STAGE_SEQUENCES.product`).
    const product = [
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
    ];
    const registered: string[] = [
      ...RESEARCH_STAGES,
      RESEARCH_CONCEPT_STAGE,
      RESEARCH_SPEC_STAGE,
      ...AGENT_PATH_STAGES,
    ];
    expect(product.filter((stage) => !registered.includes(stage))).toEqual([]);
  });
});

describe('research parameters', () => {
  it('refuses a request it cannot run, naming what is wrong', () => {
    expect(() => parseResearchParams({ ...params, goal: ' ' }, 12)).toThrow(/params\.goal/);
    expect(() =>
      parseResearchParams({ ...params, sources: [{ url: 'http://x.example' }] }, 12),
    ).toThrow(/needs an https url/);
    expect(() => parseResearchParams(params, 1)).toThrow(/at most 1 per run/);
    expect(() =>
      parseResearchParams({ ...params, sources: [], discovery: { mode: 'supplied' } }, 12),
    ).toThrow(/at least one/);
  });

  it('accepts a request with no sources and no discovery, resolving it to auto discovery', () => {
    const parsed = parseResearchParams({ goal: 'Find pains', market: 'invoicing' }, 12);
    expect(parsed.sources).toEqual([]);
    expect(parsed.discovery.mode).toBe('auto');
    expect(parsed.discovery.maxSources).toBe(12);
  });

  it('defaults an unknown category rather than refusing the source', () => {
    const parsed = parseResearchParams(
      { ...params, sources: [{ url: 'https://a.example', category: 'blog' }] },
      12,
    );
    expect(parsed.sources[0]?.category).toBe('market');
  });

  it('reads the discovery options, capped by the worker’s own limit', () => {
    const parsed = parseResearchParams(
      {
        goal: 'Find pains',
        market: 'invoicing',
        discovery: {
          mode: 'mixed',
          provider: 'brave',
          maxSources: 25,
          timeframe: '90d',
          includeDomains: ['Example.com'],
          excludeDomains: ['spam.example'],
        },
      },
      12,
    );
    expect(parsed.discovery).toEqual({
      mode: 'mixed',
      provider: 'brave',
      maxSources: 12,
      timeframe: '90d',
      includeDomains: ['example.com'],
      excludeDomains: ['spam.example'],
    });
  });
});

describe('research configuration', () => {
  it('registers nothing unless RESEARCH_PATH=1, and refuses a bad source limit', () => {
    expect(loadResearchConfig({})).toBeUndefined();
    expect(loadResearchConfig({ RESEARCH_PATH: '1' })).toMatchObject(researchConfig());
    expect(loadResearchConfig({ RESEARCH_PATH: '1', RESEARCH_MAX_SOURCES: '5' })).toMatchObject({
      maxSources: 5,
    });
    expect(() => loadResearchConfig({ RESEARCH_PATH: '1', RESEARCH_MAX_SOURCES: '0' })).toThrow(
      /RESEARCH_MAX_SOURCES/,
    );
    // The 12-vs-25 trap: the form offers 25, so the worker must accept 25 and refuse more.
    expect(loadResearchConfig({ RESEARCH_PATH: '1', RESEARCH_MAX_SOURCES: '25' })).toMatchObject({
      maxSources: 25,
    });
    expect(() => loadResearchConfig({ RESEARCH_PATH: '1', RESEARCH_MAX_SOURCES: '26' })).toThrow(
      /at most 25/,
    );
  });

  it('reads the search provider, its optional key and the discovery bounds', () => {
    const config = loadResearchConfig({
      RESEARCH_PATH: '1',
      SEARCH_PROVIDER: 'brave',
      SEARCH_API_KEY: 'brave-key',
      SEARCH_ALLOW_FALLBACK: '0',
      SEARCH_DUCKDUCKGO: '0',
      RESEARCH_TIMEFRAME: '90d',
      RESEARCH_INCLUDE_DOMAINS: 'example.com, review.example',
      RESEARCH_EXCLUDE_DOMAINS: 'spam.example',
      RESEARCH_MAX_QUERIES: '4',
      RESEARCH_MAX_ROUNDS: '1',
      RESEARCH_PER_HOST: '3',
    });
    expect(config).toMatchObject({
      provider: 'brave',
      searchApiKey: 'brave-key',
      allowSearchFallback: false,
      duckduckgoEnabled: false,
      timeframe: '90d',
      includeDomains: ['example.com', 'review.example'],
      excludeDomains: ['spam.example'],
      maxQueries: 4,
      maxRounds: 1,
      perHost: 3,
    });
    expect(loadResearchConfig({ RESEARCH_PATH: '1' })).toMatchObject({
      provider: 'auto',
      searchApiKey: null,
      allowSearchFallback: true,
      duckduckgoEnabled: true,
      maxQueries: 8,
      maxRounds: 2,
      perHost: 2,
    });
    expect(() =>
      loadResearchConfig({ RESEARCH_PATH: '1', RESEARCH_MAX_QUERIES: '9' }),
    ).toThrow(/RESEARCH_MAX_QUERIES/);
    expect(() =>
      loadResearchConfig({ RESEARCH_PATH: '1', RESEARCH_MAX_ROUNDS: '3' }),
    ).toThrow(/RESEARCH_MAX_ROUNDS/);
  });
});

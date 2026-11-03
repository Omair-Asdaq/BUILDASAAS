import { describe, expect, it } from 'vitest';

import { Tracer } from '@buildasaas/observability';
import { PolicyEngine } from '@buildasaas/policy';
import { DefaultModelGateway, OpenAiAdapter } from '@buildasaas/model-gateway';
import { HttpSourceFetcher, PoliteFetcher } from '@buildasaas/research';
import type { KnowledgeItem, Observation } from '@buildasaas/memory';
import type { ExtractionModel, WebFetcher, WebFetchResult } from '@buildasaas/research';
import type { StageOutcome } from '@buildasaas/runtime';
import {
  InMemoryEffectLedger,
  InMemoryEventSink,
  InMemoryRunStore,
  NO_PROVENANCE,
  RunExecutor,
} from '@buildasaas/runtime';
import type { RunRequest, StageContext } from '@buildasaas/runtime';

import {
  RESEARCH_SCOPE_GATE,
  RESEARCH_SPEC_STAGE,
  RESEARCH_STAGES,
  buildRunIdFor,
  createResearchHandlers,
  loadResearchConfig,
  parseResearchParams,
} from './research-path.js';
import type { BuildQueue } from './research-path.js';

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

const allowWeb = new PolicyEngine({ allowedActions: ['web_fetch', 'model_call'] });
const allowWebAndWrite = new PolicyEngine({ allowedActions: ['web_fetch', 'model_call', 'write'] });

describe('the research path', () => {
  it('stops fetching when a kill switch activates after the first source', async () => {
    const sources = fetcher();
    const policy = new PolicyEngine({ allowedActions: ['read', 'web_fetch'],
      liveKillSwitches: () => sources.asked.length === 0 ? [] :
        [{ enabled: true, scope: 'global', scopeRef: null, reason: 'fixture switch' }] });
    const handlers = createResearchHandlers({ maxSources: 12 }, { fetcher: sources, model: model(), policy });
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'switch-research-fetch', actor: 'operator', kind: 'research',
      stages: [{ key: 'collect', action: 'web_fetch', resource: 'research:sources', params }] });
    expect({ fetched: sources.asked.length, status: result.stages[0]?.status }).toEqual({ fetched: 1, status: 'failed' });
    expect(result.stages[0]?.detail).toMatch(/policy deny.*web_fetch.*fixture switch/);
  });

  it('does not retry a failed fetch after a kill switch activates', async () => {
    let calls = 0;
    const policy = new PolicyEngine({ allowedActions: ['read', 'web_fetch'],
      liveKillSwitches: () => calls === 0 ? [] :
        [{ enabled: true, scope: 'global', scopeRef: null, reason: 'fixture switch' }] });
    const flaky: WebFetcher = { fetch: () => {
      calls++;
      return Promise.resolve({ ok: false, status: 500, contentType: '', body: 'fixture failure' });
    } };
    const handlers = createResearchHandlers({ maxSources: 12 }, { fetcher: flaky, model: model(), policy });
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'switch-research-fetch-retry', actor: 'operator', kind: 'research',
      stages: [{ key: 'collect', action: 'web_fetch', resource: 'research:sources', params }] });
    expect({ calls, status: result.stages[0]?.status }).toEqual({ calls: 1, status: 'failed' });
    expect(result.stages[0]?.detail).toMatch(/policy deny.*web_fetch.*fixture switch/);
  });

  it('applies a supplied project kill switch before fetching sources', async () => {
    const sources = fetcher();
    const policy = new PolicyEngine({ allowedActions: ['read', 'web_fetch'],
      liveKillSwitches: () => [{ enabled: true, scope: 'product', scopeRef: 'project-blocked', reason: 'fixture switch' }] });
    const handlers = createResearchHandlers({ maxSources: 12 }, { fetcher: sources, model: model(), policy });
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'project-blocked-fetch', actor: 'operator', kind: 'research',
      stages: [{ key: 'collect', action: 'web_fetch', resource: 'research:sources', params: { ...params, projectId: 'project-blocked' } }] });
    expect({ fetched: sources.asked.length, status: result.stages[0]?.status }).toEqual({ fetched: 0, status: 'failed' });
    expect(result.stages[0]?.detail).toMatch(/policy deny.*web_fetch.*fixture switch/);
  });

  it('does not let a stage project differ from its run product when authorizing fetches', async () => {
    const sources = fetcher();
    const policy = new PolicyEngine({ allowedActions: ['read', 'web_fetch'],
      liveKillSwitches: () => sources.asked.length === 0 ? [] :
        [{ enabled: true, scope: 'product', scopeRef: 'product-a', reason: 'fixture switch' }] });
    const handlers = createResearchHandlers({ maxSources: 12 }, { fetcher: sources, model: model(), policy });
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'mismatch-research-project', actor: 'operator', kind: 'research',
      productId: 'product-a', stages: [{ key: 'collect', action: 'web_fetch', resource: 'research:sources',
        params: { ...params, projectId: 'product-b' } }] });
    // Refused by the executor's project check, before the handler: `denied`, not a failed stage body.
    expect({ fetched: sources.asked.length, status: result.stages[0]?.status }).toEqual({ fetched: 0, status: 'denied' });
    expect(result.stages[0]?.detail).toMatch(/project.*product/i);
  });

  it('uses the run product for fetch policy when the stage omits a project', async () => {
    const sources = fetcher();
    const policy = new PolicyEngine({ allowedActions: ['read', 'web_fetch'],
      liveKillSwitches: () => sources.asked.length === 0 ? [] :
        [{ enabled: true, scope: 'product', scopeRef: 'product-a', reason: 'fixture switch' }] });
    const handlers = createResearchHandlers({ maxSources: 12 }, { fetcher: sources, model: model(), policy });
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'run-scope-research-fetch', actor: 'operator', kind: 'research',
      productId: 'product-a', stages: [{ key: 'collect', action: 'web_fetch', resource: 'research:sources', params }] });
    expect({ fetched: sources.asked.length, status: result.stages[0]?.status }).toEqual({ fetched: 1, status: 'failed' });
    expect(result.stages[0]?.detail).toMatch(/policy deny.*web_fetch.*fixture switch/);
  });

  it('rejects a project change between stages of the same unscoped research run', async () => {
    let modelCalls = 0;
    const base = model();
    const tracked: ExtractionModel = { complete: (input) => { modelCalls++; return base.complete(input); } };
    // Every action the two stages declare, so the boundary's probe allows them and the refusal this case
    // is about is the handler's own project check, not a declaration the policy never allowed.
    const policy = new PolicyEngine({ allowedActions: ['read', 'web_fetch', 'model_call', 'write'] });
    const handlers = createResearchHandlers({ maxSources: 12 }, { fetcher: fetcher(), model: tracked, policy });
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'changing-research-project', actor: 'operator', kind: 'research',
      stages: [
        { key: 'collect', action: 'web_fetch', resource: 'research:sources', params: { ...params, projectId: 'project-a' } },
        { key: 'score', action: 'read', resource: 'research:score', params: { ...params, projectId: 'project-b' } },
      ] });
    expect(result.stages.map((stage) => stage.status)).toEqual(['succeeded', 'failed']);
    expect(modelCalls).toBe(0);
    expect(result.stages[1]?.detail).toMatch(/project.*scope/i);
  });

  it('retains the established research project when a later stage omits it', async () => {
    const seen: (string | undefined)[] = [];
    const allow = new PolicyEngine({ allowedActions: ['read', 'web_fetch', 'model_call'] });
    const policy = { authorize: (request: Parameters<PolicyEngine['authorize']>[0]) => {
      // The path's own model check asks on the model resource; the executor's boundary probe of the
      // declared action asks on the stage's (`model:extractor`), so it is not one of these.
      if (request.action === 'model_call' && request.resource === 'model:research') {
        seen.push(request.context?.productId);
      }
      return allow.authorize(request);
    } };
    const handlers = createResearchHandlers({ maxSources: 12 }, { fetcher: fetcher(), model: model(), policy });
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'inherited-research-project', actor: 'operator', kind: 'research',
      stages: [
        { key: 'collect', action: 'web_fetch', resource: 'research:sources', params: { ...params, projectId: 'project-a' } },
        { key: 'normalize', action: 'read', resource: 'model:extractor', params },
      ] });
    expect(result.stages.map((stage) => stage.status)).toEqual(['succeeded', 'succeeded']);
    expect(seen).toEqual(['project-a', 'project-a']);
  });

  it('does not follow a redirect to a host denied by policy', async () => {
    const urls: string[] = [];
    const fetchImpl: typeof fetch = (input) => {
      const url = input instanceof Request ? input.url : input.toString();
      urls.push(url);
      if (url.endsWith('/robots.txt')) return Promise.resolve(new Response('', { status: 200 }));
      if (url.startsWith('https://forum.example/')) return Promise.resolve(new Response(null,
        { status: 302, headers: { location: 'https://other.example/redirected' } }));
      return Promise.resolve(new Response('fixture content', { status: 200, headers: { 'content-type': 'text/plain' } }));
    };
    const allow = new PolicyEngine({ allowedActions: ['read', 'web_fetch'] });
    const policy = { authorize: (request: Parameters<PolicyEngine['authorize']>[0]) =>
      request.resource === 'web:other.example'
        ? { result: 'deny' as const, reason: 'fixture host denied', at: new Date().toISOString() }
        : allow.authorize(request) };
    const realFetcher = new PoliteFetcher(new HttpSourceFetcher({ fetchImpl, resolve: () => Promise.resolve(['93.184.216.34']) }),
      { delayMs: 0 });
    const handlers = createResearchHandlers({ maxSources: 12 }, { fetcher: realFetcher, model: model(), policy });
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'deny-redirect', actor: 'operator', kind: 'research',
      stages: [{ key: 'collect', action: 'web_fetch', resource: 'research:sources', params: { ...params, sources: [params.sources[0]] } }] });
    expect(urls).toEqual(['https://forum.example/robots.txt', 'https://forum.example/invoicing']);
    expect(result.stages[0]?.status).toBe('failed');
    expect(result.stages[0]?.detail).toMatch(/policy deny.*other\.example/);
  });

  it('stops after the robots request when a kill switch is activated', async () => {
    const urls: string[] = [];
    const policy = new PolicyEngine({ allowedActions: ['read', 'web_fetch'],
      liveKillSwitches: () => urls.length === 0 ? [] :
        [{ enabled: true, scope: 'global', scopeRef: null, reason: 'fixture switch' }] });
    const fetchImpl: typeof fetch = (input) => {
      urls.push(input instanceof Request ? input.url : input.toString());
      return Promise.resolve(new Response('', { status: 200, headers: { 'content-type': 'text/plain' } }));
    };
    const realFetcher = new PoliteFetcher(new HttpSourceFetcher({ fetchImpl, resolve: () => Promise.resolve(['93.184.216.34']) }),
      { delayMs: 0 });
    const handlers = createResearchHandlers({ maxSources: 12 }, { fetcher: realFetcher, model: model(), policy });
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'switch-robots-fetch', actor: 'operator', kind: 'research',
      stages: [{ key: 'collect', action: 'web_fetch', resource: 'research:sources', params: { ...params, sources: [params.sources[0]] } }] });
    expect(urls).toEqual(['https://forum.example/robots.txt']);
    expect(result.stages[0]?.status).toBe('failed');
    expect(result.stages[0]?.detail).toMatch(/policy deny.*fixture switch/);
  });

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

  it('records each ranked problem in memory as an unverified discovery with its quotes and sources', async () => {
    const observed: Observation[] = [];
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      {
        fetcher: fetcher(),
        model: model(),
        policy: allowWebAndWrite,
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

  it('refuses the score stage before its body when the policy denies a write it declares', async () => {
    const observed: Observation[] = [];
    const policy = new PolicyEngine({ allowedActions: ['read', 'web_fetch', 'model_call'] });
    const base = model();
    let modelCalls = 0;
    const tracked: ExtractionModel = { complete: (input) => { modelCalls++; return base.complete(input); } };
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      {
        fetcher: fetcher(),
        model: tracked,
        policy,
        knowledge: { observe: (input) => { observed.push(input); return Promise.resolve({} as KnowledgeItem); } },
      },
    );
    const executor = new RunExecutor({
      tracer: new Tracer(),
      policy,
      eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(),
      runs: new InMemoryRunStore(),
      handlers,
      resolveProvenance: NO_PROVENANCE,
    });
    const result = await executor.execute({
      runId: 'run-denied-write',
      actor: 'operator',
      kind: 'research',
      stages: [{ key: 'score', action: 'read', resource: 'research:score', params: { ...params, projectId: 'p-1' } }],
    });

    // `score` declares the knowledge `write` it can perform, and the policy denies it: the boundary
    // refuses the stage before the ranking runs, so no model is called and nothing is written.
    expect(observed).toEqual([]);
    expect(modelCalls).toBe(0);
    expect(result.stages[0]?.status).toBe('denied');
    expect(result.stages[0]?.detail).toBe(
      "stage 'score' is denied before its body ran: the internal action it declared, 'write', is " +
        "denied — deny-by-default: action 'write' is not allowed",
    );
  });

  it('does not call the research model when model_call is not authorized', async () => {
    const policy = new PolicyEngine({ allowedActions: ['read', 'web_fetch'] });
    const base = model();
    let modelCalls = 0;
    const tracked: ExtractionModel = { complete: (input) => { modelCalls++; return base.complete(input); } };
    const handlers = createResearchHandlers({ maxSources: 12 }, { fetcher: fetcher(), model: tracked, policy });
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'deny-research-model', actor: 'operator', kind: 'research',
      stages: [{ key: 'normalize', action: 'read', resource: 'model:extractor', params }] });
    // The `read` stage is allowed; the `model_call` it declares is not, so the boundary denies the stage
    // before its body and the model is never reached.
    expect({ modelCalls, status: result.stages[0]?.status }).toEqual({ modelCalls: 0, status: 'denied' });
    expect(result.stages[0]?.detail).toMatch(/internal action it declared, 'model_call', is denied/);
    expect(result.stages[0]?.detail).toMatch(/action 'model_call' is not allowed/);
  });

  it('rechecks model policy between extraction calls', async () => {
    let modelCalls = 0;
    const basePolicy = new PolicyEngine({ allowedActions: ['read', 'web_fetch', 'model_call'] });
    const policy = { authorize: (request: Parameters<PolicyEngine['authorize']>[0]) =>
      request.action === 'model_call' && modelCalls > 0
        ? { result: 'deny' as const, reason: 'fixture switch', at: new Date().toISOString() }
        : basePolicy.authorize(request) };
    const base = model();
    const tracked: ExtractionModel = { complete: (input) => { modelCalls++; return base.complete(input); } };
    const handlers = createResearchHandlers({ maxSources: 12 }, { fetcher: fetcher(), model: tracked, policy });
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'switch-research-model', actor: 'operator', kind: 'research',
      stages: [{ key: 'normalize', action: 'read', resource: 'model:extractor', params }] });
    expect({ modelCalls, status: result.stages[0]?.status }).toEqual({ modelCalls: 1, status: 'failed' });
    expect(result.stages[0]?.detail).toMatch(/policy deny.*model_call.*fixture switch/);
  });

  it('forwards the stage signal to every research model call', async () => {
    const seen: (AbortSignal | undefined)[] = [];
    const base = model();
    const tracked: ExtractionModel = {
      complete: (input) => {
        seen.push(input.signal);
        return base.complete(input);
      },
    };
    const policy = new PolicyEngine({ allowedActions: ['read', 'web_fetch', 'model_call'] });
    const handlers = createResearchHandlers({ maxSources: 12 }, { fetcher: fetcher(), model: tracked, policy });
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'signal-research-model', actor: 'operator', kind: 'research',
      stages: [{ key: 'normalize', action: 'read', resource: 'model:extractor', params }] });

    expect(result.stages[0]?.status).toBe('succeeded');
    // One injection point covers every call the pipeline makes through this port: each one carries the
    // stage's own, live signal — the same field the gateway forwards to the provider's transport.
    expect(seen.length).toBeGreaterThan(1);
    for (const signal of seen) {
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal?.aborted).toBe(false);
    }
  });

  it('fails the stage when the model policy check errors during grouping', async () => {
    let modelCalls = 0;
    // `write` is allowed so the boundary's probe lets the stage run: the refusal this case is about is
    // the one the body's own grouping check raises.
    const basePolicy = new PolicyEngine({ allowedActions: ['read', 'web_fetch', 'model_call', 'write'] });
    const policy = { authorize: (request: Parameters<PolicyEngine['authorize']>[0]) => {
      if (request.action === 'model_call' && modelCalls >= 2) throw new Error('fixture policy unavailable');
      return basePolicy.authorize(request);
    } };
    const base = model();
    const tracked: ExtractionModel = { complete: (input) => { modelCalls++; return base.complete(input); } };
    const handlers = createResearchHandlers({ maxSources: 12 }, { fetcher: fetcher(), model: tracked, policy });
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'error-research-model', actor: 'operator', kind: 'research',
      stages: [{ key: 'score', action: 'read', resource: 'research:score', params }] });
    expect({ modelCalls, status: result.stages[0]?.status }).toEqual({ modelCalls: 2, status: 'failed' });
    expect(result.stages[0]?.detail).toMatch(/policy check failed/);
    expect(result.stages[0]?.detail).not.toContain('fixture policy unavailable');
  });

  it('does not retry a research provider after a model kill switch becomes active', async () => {
    let calls = 0;
    const policy = new PolicyEngine({ allowedActions: ['read', 'web_fetch', 'model_call'],
      liveKillSwitches: () => calls === 0 ? [] : [{ enabled: true, scope: 'global', scopeRef: null, reason: 'fixture switch' }] });
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'fixture', transport: () => {
        calls++;
        return Promise.resolve(new Response(JSON.stringify({ error: { message: 'fixture failure' } }), { status: 500 }));
      } }) },
      routes: { M: [{ provider: 'openai', model: 'fixture' }] },
      retry: { maxAttempts: 2, baseDelayMs: 0 },
    });
    const handlers = createResearchHandlers({ maxSources: 12 }, { fetcher: fetcher(), model: gateway, policy });
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'retry-research-model', actor: 'operator', kind: 'research',
      stages: [{ key: 'normalize', action: 'read', resource: 'model:extractor', params }] });
    expect({ calls, status: result.stages[0]?.status }).toEqual({ calls: 1, status: 'failed' });
    expect(result.stages[0]?.detail).toMatch(/policy deny.*model_call.*fixture switch/);
  });

  it('does not call a model while the requested project kill switch is active', async () => {
    const policy = new PolicyEngine({ allowedActions: ['read', 'web_fetch', 'model_call'],
      liveKillSwitches: () => [{ enabled: true, scope: 'product', scopeRef: 'project-blocked', reason: 'fixture switch' }] });
    const base = model();
    let modelCalls = 0;
    const tracked: ExtractionModel = { complete: (input) => { modelCalls++; return base.complete(input); } };
    const handlers = createResearchHandlers({ maxSources: 12 }, { fetcher: fetcher(), model: tracked, policy });
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'project-blocked-model', actor: 'operator', kind: 'research',
      stages: [{ key: 'normalize', action: 'read', resource: 'model:extractor', params: { ...params, projectId: 'project-blocked' } }] });
    expect({ modelCalls, status: result.stages[0]?.status }).toEqual({ modelCalls: 0, status: 'failed' });
    expect(result.stages[0]?.detail).toContain('fixture switch');
  });

  it('does not call a model when its internal authorization requires approval', async () => {
    let modelCalls = 0;
    const allow = new PolicyEngine({ allowedActions: ['read', 'web_fetch'] });
    const policy = { authorize: (request: Parameters<PolicyEngine['authorize']>[0]) =>
      request.action === 'model_call'
        ? { result: 'require_approval' as const, reason: 'fixture hold', at: new Date().toISOString() }
        : allow.authorize(request) };
    const base = model();
    const tracked: ExtractionModel = { complete: (input) => { modelCalls++; return base.complete(input); } };
    const handlers = createResearchHandlers({ maxSources: 12 }, { fetcher: fetcher(), model: tracked, policy });
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: 'held-research-model', actor: 'operator', kind: 'research',
      stages: [{ key: 'normalize', action: 'read', resource: 'model:extractor', params }] });
    // The `read` stage is allowed and the action it declares is held: the boundary raises the stage's one
    // question, and with no inbox wired nobody is asked, so the stage is `blocked` — not run, not failed.
    expect({ modelCalls, status: result.stages[0]?.status }).toEqual({ modelCalls: 0, status: 'blocked' });
    expect(result.stages[0]?.detail).toMatch(/declares the internal action 'model_call'.*fixture hold/);
  });

  it('does not write while a knowledge operation requires approval', async () => {
    const observed: Observation[] = [];
    const policy = {
      authorize: (request: Parameters<PolicyEngine['authorize']>[0]) =>
        request.action === 'write'
          ? { result: 'require_approval' as const, reason: 'operator approval required', at: new Date().toISOString() }
          : allowWeb.authorize(request),
    };
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: fetcher(), model: model(), policy,
        knowledge: { observe: (input) => { observed.push(input); return Promise.resolve({} as KnowledgeItem); } } },
    );
    const result = await handlers.score.run(context('run-held-write', 'score', { ...params, projectId: 'p-1' }));
    expect(observed).toEqual([]);
    expect(result.detail).toContain('policy require_approval');
  });

  it('rechecks policy for each finding and stops when the project kill switch is enabled', async () => {
    const observed: Observation[] = [];
    const policy = new PolicyEngine({
      allowedActions: ['web_fetch', 'model_call', 'write'],
      liveKillSwitches: () => observed.length === 0 ? [] : [{
        enabled: true, scope: 'product', scopeRef: 'p-1', reason: 'stop fixture writes',
      }],
    });
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: fetcher(), model: model(), policy,
        knowledge: { observe: (input) => { observed.push(input); return Promise.resolve({} as KnowledgeItem); } } },
    );
    const result = await handlers.score.run(context('run-switch-write', 'score', { ...params, projectId: 'p-1' }));
    expect(observed).toHaveLength(1);
    expect(result.detail).toContain('Recorded 1 finding(s)');
    expect(result.detail).toContain('policy deny');
    expect(result.detail).toContain('stop fixture writes');
  });

  it('reports a finding it could not record without failing the research', async () => {
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      {
        fetcher: fetcher(),
        model: model(),
        policy: allowWebAndWrite,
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
  const inbox = (outcome: 'approved' | 'denied', actor: string | null = null) => {
    const raised: Raised[] = [];
    return {
      raised,
      raise: (input: Raised) => {
        raised.push(input);
        return Promise.resolve({ record: { outcome, actor } });
      },
    };
  };
  /** The build queue: what was asked of it, in order. */
  const queue = () => {
    const calls: { step: 'submit'; input: unknown }[] = [];
    const builds: BuildQueue = {
      submit: (input) => {
        calls.push({ step: 'submit', input });
        return Promise.resolve('created');
      },
    };
    return { calls, builds };
  };
  const specify = (handlers: ReturnType<typeof createResearchHandlers>, runId: string) =>
    handlers[RESEARCH_SPEC_STAGE].run(context(runId, RESEARCH_SPEC_STAGE));

  it.each([
    { key: 'score', action: 'read', resource: 'research:score', allowedCalls: 2 },
    { key: 'specify', action: 'generate', resource: 'research:specification', allowedCalls: 3 },
  ])('does not bypass model policy during $key or substitute a fallback', async (stage) => {
    let modelCalls = 0;
    // Every action the stage declares is allowed, so the boundary's probe lets it run and the per-call
    // model check below is what the stage meets.
    const basePolicy = new PolicyEngine({ allowedActions: ['read', 'generate', 'web_fetch', 'model_call', 'write'] });
    const policy = { authorize: (request: Parameters<PolicyEngine['authorize']>[0]) =>
      request.action === 'model_call' && modelCalls >= stage.allowedCalls
        ? { result: 'deny' as const, reason: 'fixture switch', at: new Date().toISOString() }
        : basePolicy.authorize(request) };
    const base = drafting(draft);
    const tracked: ExtractionModel = { complete: (input) => { modelCalls++; return base.complete(input); } };
    const { calls, builds } = queue();
    const handlers = createResearchHandlers({ maxSources: 12 },
      { fetcher: fetcher(), model: tracked, policy, approvals: inbox('approved'), builds });
    const executor = new RunExecutor({ tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(), runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE });
    const result = await executor.execute({ runId: `stop-research-${stage.key}`, actor: 'operator', kind: 'research',
      stages: [{ key: stage.key, action: stage.action, resource: stage.resource, params }] });
    expect({ modelCalls, status: result.stages[0]?.status, builds: calls.length })
      .toEqual({ modelCalls: stage.allowedCalls, status: 'failed', builds: 0 });
    expect(result.stages[0]?.detail).toMatch(/policy deny.*model_call.*fixture switch/);
  });

  it('drafts a brief whose every requirement cites the research, and adopts it only when approved', async () => {
    const approvals = inbox('approved');
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: fetcher(), model: drafting(draft), policy: allowWeb, approvals },
    );
    const { detail } = await specify(handlers, 'run-s');

    expect(detail).toContain('Scope approved by an operator.');
    expect(detail).toContain('1 drafted requirement(s) cited no verified quote and were dropped.');
    expect(detail).toContain('# Quick invoices');
    expect(detail).toContain('1. Create an invoice from a saved client in one step.');
    expect(detail).toMatch(/Evidence: \u201c[^\u201d]*slow and manual[^\u201d]*\u201d \(https:\/\/[a-z.]+\/[a-z]+\)/);
    expect(detail).not.toContain('crypto');
    expect(approvals.raised).toHaveLength(1);
    expect(approvals.raised[0]).toMatchObject({ gateKey: RESEARCH_SCOPE_GATE, stageId: 'specify' });
    expect(approvals.raised[0]?.operations[0]).toContain('adopt "Quick invoices"');
    expect(approvals.raised[0]?.evidence?.[0]).toContain('# Quick invoices');
  });

  it('does not let a caller run specification generation under read-only stage authority', async () => {
    const policy = new PolicyEngine({ allowedActions: ['read', 'web_fetch'] });
    const web = fetcher();
    const baseModel = drafting(draft);
    let modelCalls = 0;
    const trackedModel: ExtractionModel = {
      complete: (input) => { modelCalls++; return baseModel.complete(input); },
    };
    const { calls, builds } = queue();
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: web, model: trackedModel, policy, approvals: inbox('approved'), builds },
    );
    const events = new InMemoryEventSink();
    const executor = new RunExecutor({
      tracer: new Tracer(), policy, eventLog: events, effects: new InMemoryEffectLedger(),
      runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE,
    });
    const result = await executor.execute({
      runId: 'forged-specification', actor: 'operator', kind: 'research',
      stages: [{ key: RESEARCH_SPEC_STAGE, action: 'read', resource: 'research:specification', params }],
    });
    expect({ status: result.stages[0]?.status, fetches: web.asked.length, modelCalls, builds: calls.length })
      .toEqual({ status: 'denied', fetches: 0, modelCalls: 0, builds: 0 });
    expect(events.types()).toContain('stage.denied');
  });

  it('requires the expected resource even when generate is allowed', async () => {
    const policy = new PolicyEngine({ allowedActions: ['generate', 'web_fetch'] });
    const web = fetcher();
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: web, model: drafting(draft), policy, approvals: inbox('approved') },
    );
    const executor = new RunExecutor({
      tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(), effects: new InMemoryEffectLedger(),
      runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE,
    });
    const result = await executor.execute({
      runId: 'forged-specification-resource', actor: 'operator', kind: 'research',
      stages: [{ key: RESEARCH_SPEC_STAGE, action: 'generate', resource: 'unrelated', params }],
    });
    expect(result.stages[0]?.status).toBe('denied');
    expect(web.asked).toEqual([]);
  });

  it('does not start specification work when generate requires an unavailable approval', async () => {
    const policy = new PolicyEngine({ allowedActions: ['generate', 'web_fetch'], approvalThreshold: 'write' });
    const web = fetcher();
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: web, model: drafting(draft), policy, approvals: inbox('approved') },
    );
    const executor = new RunExecutor({
      tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(), effects: new InMemoryEffectLedger(),
      runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE,
    });
    const result = await executor.execute({
      runId: 'approval-held-specification', actor: 'operator', kind: 'research',
      stages: [{ key: RESEARCH_SPEC_STAGE, action: 'generate', resource: 'research:specification', params }],
    });
    expect(result.stages[0]?.status).toBe('blocked');
    expect(web.asked).toEqual([]);
  });

  it('allows the correctly described specification when policy permits it', async () => {
    const policy = new PolicyEngine({ allowedActions: ['generate', 'web_fetch', 'model_call'] });
    const { calls, builds } = queue();
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: fetcher(), model: drafting(draft), policy, approvals: inbox('approved'), builds },
    );
    const executor = new RunExecutor({
      tracer: new Tracer(), policy, eventLog: new InMemoryEventSink(), effects: new InMemoryEffectLedger(),
      runs: new InMemoryRunStore(), handlers, resolveProvenance: NO_PROVENANCE,
    });
    const result = await executor.execute({
      runId: 'allowed-specification', actor: 'operator', kind: 'research',
      stages: [{ key: RESEARCH_SPEC_STAGE, action: 'generate', resource: 'research:specification', params }],
    });
    expect(result.status).toBe('succeeded');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toMatchObject({ runId: 'build-allowed-specification', kind: 'build' });
  });

  it('starts the build the operator approved: the agent path, with the cited brief as its spec', async () => {
    const { calls, builds } = queue();
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      {
        fetcher: fetcher(),
        model: drafting(draft),
        policy: allowWeb,
        approvals: inbox('approved', 'operator:ada'),
        builds,
      },
    );
    const { detail } = await specify(handlers, 'run-b');

    expect(detail).toContain('Scope approved by an operator; build run build-run-b recorded for dispatch.');
    expect(calls.map((call) => call.step)).toEqual(['submit']);
    const started = calls[0]?.input as RunRequest;
    expect(started.runId).toBe('build-run-b');
    expect(started).toMatchObject({ runId: 'build-run-b', actor: 'operator:ada', kind: 'build' });
    expect(started.stages.map((stage) => stage.key)).toEqual(['plan', 'code', 'test', 'review']);
    for (const stage of started.stages) {
      expect(stage.params?.researchRunId).toBe('run-b');
      // The evidence travels with the brief: every requirement still names the words it rests on.
      expect(String(stage.params?.spec)).toContain('1. Create an invoice from a saved client in one step.');
      expect(String(stage.params?.spec)).toMatch(/Evidence: \u201c[^\u201d]*slow and manual/);
    }
    expect(buildRunIdFor('run-b')).toBe('build-run-b');
  });

  it('adds the release stage to the build where the worker releases builds', async () => {
    const { calls, builds } = queue();
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      {
        fetcher: fetcher(),
        model: drafting(draft),
        policy: allowWeb,
        approvals: inbox('approved'),
        builds,
        buildStages: [{ key: 'package', action: 'package', resource: 'image:workspace', retrySafe: true }],
      },
    );
    await specify(handlers, 'run-r');
    const started = calls[0]?.input as RunRequest;
    expect(started.stages.map((stage) => stage.key)).toEqual(['plan', 'code', 'test', 'review', 'package']);
  });

  it('starts no build when the scope is declined, or when no build queue is configured', async () => {
    const { calls, builds } = queue();
    const declined = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: fetcher(), model: drafting(draft), policy: allowWeb, approvals: inbox('denied'), builds },
    );
    await specify(declined, 'run-q').catch(() => undefined);
    expect(calls).toEqual([]);

    const unwired = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: fetcher(), model: drafting(draft), policy: allowWeb, approvals: inbox('approved') },
    );
    const { detail } = await specify(unwired, 'run-u');
    expect(detail).toContain('No build was started: the agent path is not configured on this worker.');
  });

  it('leaves the scope unapproved without an inbox, and failed when an operator declines it', async () => {
    const without = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: fetcher(), model: drafting(draft), policy: allowWeb },
    );
    const unresolved = await specify(without, 'run-n').catch((caught: unknown) => caught);
    expect((unresolved as StageOutcome).outcome).toBe('unresolved');
    expect((unresolved as StageOutcome).message).toContain('NOT approved');

    const declined = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: fetcher(), model: drafting(draft), policy: allowWeb, approvals: inbox('denied') },
    );
    const failed = await specify(declined, 'run-d').catch((caught: unknown) => caught);
    expect((failed as StageOutcome).outcome).toBe('failed');
    expect((failed as StageOutcome).message).toContain('not approved (denied)');
  });

  it('raises nothing when the draft cites no verified quote', async () => {
    const approvals = inbox('approved');
    const handlers = createResearchHandlers(
      { maxSources: 12 },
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

describe('a provider that fails during research', () => {
  /** The stage itself reads, and every provider attempt is a separately authorized model call. */
  const researchPolicy = new PolicyEngine({
    allowedActions: ['read', 'web_fetch', 'model_call'],
  });

  /**
   * The **real** gateway over a faked transport, so each failure travels the gateway's own
   * classification (retry / no retry) before the research stage ever sees it. No network request is
   * made: the transport is a function in this file.
   */
  function gatewayWith(
    transport: () => Promise<Response>,
    maxAttempts = 3,
  ): DefaultModelGateway {
    return new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'fixture', transport }) },
      routes: { M: [{ provider: 'openai', model: 'fixture' }] },
      retry: { maxAttempts, baseDelayMs: 0 },
    });
  }

  function executorWith(model: ExtractionModel): RunExecutor {
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: fetcher(), model, policy: researchPolicy },
    );
    return new RunExecutor({
      tracer: new Tracer(),
      policy: researchPolicy,
      eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(),
      runs: new InMemoryRunStore(),
      handlers,
      resolveProvenance: NO_PROVENANCE,
    });
  }

  it('fails the stage when every attempt of a 5xx provider fails, and never reports an empty market', async () => {
    let attempts = 0;
    const gateway = gatewayWith(() => {
      attempts += 1;
      return Promise.resolve(
        new Response(JSON.stringify({ error: { message: 'upstream unavailable' } }), { status: 503 }),
      );
    });

    const result = await executorWith(gateway).execute({
      runId: 'research-provider-5xx',
      actor: 'operator',
      kind: 'research',
      stages: [{ key: 'normalize', action: 'read', resource: 'model:extractor', params }],
    });

    // Two documents, three classified attempts each: the gateway's bounded retry, not a stage loop.
    expect(attempts).toBe(6);
    expect(result.status).toBe('failed');
    expect(result.stages[0]?.status).toBe('failed');
    expect(result.stages[0]?.detail).toMatch(/extraction failed for every source/);
    expect(result.stages[0]?.detail).toMatch(/upstream unavailable/);
  }, 30_000);

  it('does not retry a timed-out research call, and reports the timeout rather than no findings', async () => {
    let attempts = 0;
    const gateway = gatewayWith(() => {
      attempts += 1;
      return Promise.reject(
        new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
      );
    });

    const result = await executorWith(gateway).execute({
      runId: 'research-provider-timeout',
      actor: 'operator',
      kind: 'research',
      stages: [{ key: 'normalize', action: 'read', resource: 'model:extractor', params }],
    });

    // One attempt per document: a timeout is a failed step, not a flake to retry.
    expect(attempts).toBe(2);
    expect(result.status).toBe('failed');
    expect(result.stages[0]?.detail).toMatch(/aborted due to timeout/);
    expect(result.stages[0]?.detail).not.toMatch(/no complaints/i);
  }, 30_000);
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

/**
 * Every effectful research stage is bound at registration, so the *label* cannot decide what the
 * handler may do. The policy here allows every action the handlers use, so a `denied` result can only
 * be the binding — not the allowlist, a kill switch or an internal seam check.
 */
describe('registered research stages are bound to their action and resource', () => {
  const CASES = [
    { key: 'scope', action: 'read', resource: 'research:scope', forgedAction: 'sandbox_exec' },
    { key: 'collect', action: 'web_fetch', resource: 'research:sources', forgedAction: 'read' },
    { key: 'normalize', action: 'read', resource: 'model:extractor', forgedAction: 'sandbox_exec' },
    { key: 'score', action: 'read', resource: 'research:score', forgedAction: 'sandbox_exec' },
  ] as const;

  function wired() {
    const sources = fetcher();
    let modelCalls = 0;
    const base = model();
    const observed: Observation[] = [];
    const policy = new PolicyEngine({
      allowedActions: ['read', 'web_fetch', 'model_call', 'write', 'sandbox_exec'],
    });
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      {
        fetcher: sources,
        model: { complete: (input) => { modelCalls += 1; return base.complete(input); } },
        policy,
        knowledge: {
          observe: (input) => { observed.push(input); return Promise.resolve({} as KnowledgeItem); },
        },
      },
    );
    const execute = (stage: { key: string; action: string; resource: string }) =>
      new RunExecutor({
        tracer: new Tracer(),
        policy,
        eventLog: new InMemoryEventSink(),
        effects: new InMemoryEffectLedger(),
        runs: new InMemoryRunStore(),
        handlers,
        resolveProvenance: NO_PROVENANCE,
      }).execute({
        runId: `bound-${stage.key}`,
        actor: 'operator',
        kind: 'research',
        stages: [{ ...stage, params }],
      });
    const effects = () => ({
      fetched: sources.asked.length,
      modelCalls,
      knowledgeWrites: observed.length,
    });
    return { execute, effects };
  }

  for (const entry of CASES) {
    it(`refuses a forged action on '${entry.key}' before the handler or any effect`, async () => {
      const { execute, effects } = wired();
      const result = await execute({ key: entry.key, action: entry.forgedAction, resource: entry.resource });

      expect(result.stages[0]?.status).toBe('denied');
      expect(result.stages[0]?.detail).toContain(`${entry.action} on ${entry.resource}`);
      expect(effects()).toEqual({ fetched: 0, modelCalls: 0, knowledgeWrites: 0 });
    });

    it(`refuses a forged resource on '${entry.key}' before the handler or any effect`, async () => {
      const { execute, effects } = wired();
      const result = await execute({ key: entry.key, action: entry.action, resource: 'research:other' });

      expect(result.stages[0]?.status).toBe('denied');
      expect(effects()).toEqual({ fetched: 0, modelCalls: 0, knowledgeWrites: 0 });
    });

    it(`runs '${entry.key}' when the stage requests its declared action and resource`, async () => {
      const { execute } = wired();
      const result = await execute({ key: entry.key, action: entry.action, resource: entry.resource });

      expect(result.stages[0]?.status).toBe('succeeded');
    });
  }
});

/**
 * The internal checks the research stages perform, under a policy that holds every write-class action for
 * a human. The one stage approval is what satisfies them, and only for the actions the handler declares:
 * an action outside the approval stays a gate, a refusal stays a refusal, and a later stage inherits
 * nothing. Fakes only — no network, no provider, no knowledge store.
 */
describe('a research stage approval covers only the internal actions it declared', () => {
  const gated = (extra: { killSwitch?: boolean } = {}): PolicyEngine =>
    new PolicyEngine({
      allowedActions: ['read', 'web_fetch', 'model_call', 'write'],
      approvalThreshold: 'write',
      ...(extra.killSwitch === true
        ? {
            killSwitches: [
              { enabled: true, scope: 'global' as const, scopeRef: null, reason: 'fixture stop' },
            ],
          }
        : {}),
    });

  /** What the executor hands a stage body: this attempt's stage, and the actions a human approved. */
  const at = (stageKey: string, ...actions: string[]): StageContext => ({
    ...context('run-internal', stageKey),
    approvedActions: new Set(actions),
  });

  const observed = (): { writes: Observation[] } => {
    const writes: Observation[] = [];
    return { writes };
  };

  it('reads the sources when the approval named the fetch', async () => {
    const sources = fetcher();
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: sources, model: model(), policy: gated() },
    );

    const detail = (await handlers.collect.run(at('collect', 'web_fetch'))).detail;

    expect(detail).toContain('Read 2 of 2 source(s).');
    expect(sources.asked).toHaveLength(2);
  });

  it('refuses the fetch when the approval did not name it, and reads nothing', async () => {
    const sources = fetcher();
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: sources, model: model(), policy: gated() },
    );

    await expect(handlers.collect.run(at('collect', 'model_call'))).rejects.toThrow(
      /research: policy require_approval for web_fetch/,
    );
    expect(sources.asked).toEqual([]);
  });

  it('keeps a refusal even when the approval named the fetch', async () => {
    const sources = fetcher();
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: sources, model: model(), policy: gated({ killSwitch: true }) },
    );

    await expect(handlers.collect.run(at('collect', 'web_fetch'))).rejects.toThrow(
      /research: policy deny for web_fetch.*fixture stop/,
    );
    expect(sources.asked).toEqual([]);
  });

  it('records the findings only when the approval named the knowledge write', async () => {
    const covered = observed();
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      {
        fetcher: fetcher(),
        model: model(),
        policy: gated(),
        knowledge: {
          observe: (input) => {
            covered.writes.push(input);
            return Promise.resolve({} as KnowledgeItem);
          },
        },
      },
    );

    const recorded = (
      await handlers.score.run(at('score', 'web_fetch', 'model_call', 'write'))
    ).detail;
    expect(recorded).toContain('Recorded 2 finding(s) in memory as unverified discoveries');
    expect(covered.writes).toHaveLength(2);

    // The same stage with an approval that named the fetch and the model but not the write: the ranking
    // still succeeds, the optional write is skipped, and the detail says why.
    const held = observed();
    const narrower = createResearchHandlers(
      { maxSources: 12 },
      {
        fetcher: fetcher(),
        model: model(),
        policy: gated(),
        knowledge: {
          observe: (input) => {
            held.writes.push(input);
            return Promise.resolve({} as KnowledgeItem);
          },
        },
      },
    );
    const stopped = (await narrower.score.run(at('score', 'web_fetch', 'model_call'))).detail;
    expect(held.writes).toEqual([]);
    expect(stopped).toContain('Recording stopped: policy require_approval for knowledge write');
  });

  it('asks once per stage that declares a gated action, and carries nothing between them', async () => {
    const sources = fetcher();
    let modelCalls = 0;
    const base = model();
    const raised: { stageId: string; operations: string[]; gateKey: string }[] = [];
    const answers = ['approved', 'denied'] as const;
    const policy = gated();
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      {
        fetcher: sources,
        model: { complete: (input) => { modelCalls += 1; return base.complete(input); } },
        policy,
      },
    );
    const executor = new RunExecutor({
      tracer: new Tracer(),
      policy,
      eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(),
      runs: new InMemoryRunStore(),
      handlers,
      resolveProvenance: NO_PROVENANCE,
      approvals: {
        raise: (input) => {
          raised.push({ stageId: input.stageId, operations: input.operations, gateKey: input.gateKey });
          const outcome = answers[raised.length - 1] ?? 'escalated';
          return Promise.resolve({ record: { outcome, actor: 'ops' } });
        },
      },
    });

    const result = await executor.execute({
      runId: 'run-internal-stages',
      actor: 'operator',
      kind: 'research',
      stages: [
        // Held for a human: approved once, and its internal fetch runs under that approval.
        { key: 'collect', action: 'web_fetch', resource: 'research:sources', params },
        // Allowed outright (a `read` stage under a `write` threshold), but it declares a `model_call` the
        // threshold holds — so the boundary asks its **own** question, and the first stage's approval
        // answers nothing about it. This operator declines it and no body runs.
        { key: 'normalize', action: 'read', resource: 'model:extractor', params },
      ],
    });

    expect(raised.map((question) => question.stageId)).toEqual(['collect', 'normalize']);
    expect(raised[0]).toEqual({
      stageId: 'collect',
      gateKey: 'policy',
      operations: [
        expect.stringMatching(/^web_fetch on research:sources \(stage collect; request [0-9a-f]{16}\)$/),
        "internal action 'web_fetch' performed by stage 'collect'",
      ],
    });
    expect(raised[1]?.operations).toEqual([
      expect.stringMatching(/^read on model:extractor \(stage normalize; request [0-9a-f]{16}\)$/),
      "internal action 'model_call' performed by stage 'normalize'",
      "internal action 'web_fetch' performed by stage 'normalize'",
    ]);
    expect(result.stages.map((stage) => stage.status)).toEqual(['succeeded', 'denied']);
    // The denied stage reached neither its model nor its fetcher: only `collect`'s two reads happened.
    expect(modelCalls).toBe(0);
    expect(sources.asked).toHaveLength(2);
  });

  it('runs the read-only stage end to end under a threshold, once its one approval covers the model call', async () => {
    const sources = fetcher();
    let modelCalls = 0;
    const base = model();
    const raised: { operations: string[] }[] = [];
    const policy = gated();
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      {
        fetcher: sources,
        model: { complete: (input) => { modelCalls += 1; return base.complete(input); } },
        policy,
      },
    );
    const executor = new RunExecutor({
      tracer: new Tracer(),
      policy,
      eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(),
      runs: new InMemoryRunStore(),
      handlers,
      resolveProvenance: NO_PROVENANCE,
      approvals: {
        raise: (input) => {
          raised.push({ operations: input.operations });
          return Promise.resolve({ record: { outcome: 'approved', actor: 'ops' } });
        },
      },
    });

    const result = await executor.execute({
      runId: 'run-read-stage',
      actor: 'operator',
      kind: 'research',
      stages: [{ key: 'normalize', action: 'read', resource: 'model:extractor', params }],
    });

    // A `read` label is below the threshold, so nothing about the stage itself asks — but it declares the
    // `model_call` and the fetch its body performs, and the boundary asks about those once. The approved
    // answer is what the extraction and the two fetches run under.
    expect(raised).toEqual([
      {
        operations: [
          expect.stringMatching(/^read on model:extractor \(stage normalize; request [0-9a-f]{16}\)$/),
          "internal action 'model_call' performed by stage 'normalize'",
          "internal action 'web_fetch' performed by stage 'normalize'",
        ],
      },
    ]);
    expect(modelCalls).toBe(2);
    expect(sources.asked).toHaveLength(2);
    expect(result.stages[0]?.status).toBe('succeeded');
    expect(result.status).toBe('succeeded');
  });

  it('declares the internal actions each stage performs, and only those', () => {
    const handlers = createResearchHandlers(
      { maxSources: 12 },
      { fetcher: fetcher(), model: model(), policy: gated() },
    );
    expect(handlers.collect.internalActions).toEqual(['web_fetch']);
    expect(handlers.normalize.internalActions).toEqual(['model_call', 'web_fetch']);
    expect(handlers.score.internalActions).toEqual(['model_call', 'web_fetch', 'write']);
    expect(handlers.specify.internalActions).toEqual(['model_call', 'web_fetch']);
    // `scope` computes a plan from the params and performs no internal effect, so it declares nothing and
    // the boundary has nothing to probe for it.
    expect(handlers.scope.internalActions).toBeUndefined();
  });
});

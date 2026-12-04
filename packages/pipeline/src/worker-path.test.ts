import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { WebFetcher } from '@buildasaas/research';
import type { StageContext } from '@buildasaas/runtime';
import { afterEach, describe, expect, it } from 'vitest';

import {
  PhaseArtifactStore,
  createPhasePathHandlers,
  loadPhasePathConfig,
} from './worker-path.js';

const roots: string[] = [];

function root(): string {
  const dir = mkdtempSync(join(tmpdir(), 'buildasaas-phase-'));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const fetcher: WebFetcher = {
  fetch: () =>
    Promise.resolve({
      ok: true,
      status: 200,
      contentType: 'text/plain',
      body: 'reporting dashboard is slow and confusing\ninvoice export is missing',
    }),
};

const context = (params: Record<string, unknown>, runId = 'run-phase-1'): StageContext =>
  ({
    runId,
    stageKey: 'phases',
    params,
    span: undefined,
  }) as unknown as StageContext;

const allow = {
  authorize: () => ({
    result: 'allow' as const,
    reason: 'test allow',
    at: '2026-01-01T00:00:00.000Z',
  }),
};
const deny = {
  authorize: () => ({
    result: 'deny' as const,
    reason: 'not allowed',
    at: '2026-01-01T00:00:00.000Z',
  }),
};

describe('the phase worker path', () => {
  it('is gated on PHASE_PATH=1 and refuses a missing artifact root', () => {
    expect(loadPhasePathConfig({})).toBeUndefined();
    expect(() => loadPhasePathConfig({ PHASE_PATH: '1' })).toThrow(/PHASE_ARTIFACT_ROOT/);
    expect(
      loadPhasePathConfig({
        PHASE_PATH: '1',
        PHASE_ARTIFACT_ROOT: root(),
        PHASE_ACTOR: 'a',
        PHASE_MODEL_ANALYSIS: '1',
      }),
    ).toMatchObject({ actor: 'a', modelAnalysis: true });
  });

  it('keeps the phase-4-8 analyst switch off unless PHASE_MODEL_ANALYSTS=1 asks for it', () => {
    // Two switches, deliberately: wanting concept scores is not the same as wanting five more calls
    // per run, and a worker with neither must still boot deterministically.
    const base = { PHASE_PATH: '1', PHASE_ARTIFACT_ROOT: root() };
    expect(loadPhasePathConfig(base)?.modelPhaseAnalysts).toBe(false);
    expect(loadPhasePathConfig({ ...base, PHASE_MODEL_ANALYSIS: '1' })?.modelPhaseAnalysts).toBe(
      false,
    );
    expect(loadPhasePathConfig({ ...base, PHASE_MODEL_ANALYSTS: '1' })?.modelPhaseAnalysts).toBe(true);
  });

  it('refuses PHASE_MODEL_ANALYSTS=1 without a model, rather than silently degrading', () => {
    expect(() =>
      createPhasePathHandlers(
        { artifactRoot: root(), actor: 'system:pipeline', modelAnalysis: false, modelPhaseAnalysts: true },
        { pool: {} as never, policy: allow, fetcher },
      ),
    ).toThrow(/PHASE_MODEL_ANALYSTS=1 requires MODEL_\*/);
  });

  it('writes and reads a run-scoped artifact, refusing another run', () => {
    const store = new PhaseArtifactStore(root());
    const result = { productId: 'product-1', phase1: {} } as never;
    store.write('run-a', result);
    expect(store.read('run-a')).toEqual(result);
    expect(store.read('run-b')).toBeUndefined();
    // A traversal-shaped run id is sanitized and digest-suffixed, so it still lands under the root
    // (assertInsideRoot also rejects a resolved path that leaves it).
    expect(() => store.write('../escape', result)).not.toThrow();
  });

  it('refuses a non-https source before any fetch', async () => {
    const handlers = createPhasePathHandlers(
      { artifactRoot: root(), actor: 'system:pipeline', modelAnalysis: false, modelPhaseAnalysts: false },
      { pool: {} as never, policy: allow, fetcher },
    );
    await expect(
      handlers.phases.run(
        context({
          goal: 'goal',
          market: 'market',
          sources: [{ url: 'http://example.com/a', category: 'market' }],
        }),
      ),
    ).rejects.toThrow(/must be https/);
  });

  it('refuses a source the policy does not allow, and does not fetch it', async () => {
    let fetches = 0;
    const counting: WebFetcher = {
      fetch: () => {
        fetches += 1;
        return fetcher.fetch('');
      },
    };
    const handlers = createPhasePathHandlers(
      { artifactRoot: root(), actor: 'system:pipeline', modelAnalysis: false, modelPhaseAnalysts: false },
      { pool: {} as never, policy: deny, fetcher: counting },
    );
    await expect(
      handlers.phases.run(
        context({
          goal: 'goal',
          market: 'market',
          sources: [{ url: 'https://example.com/a', category: 'market' }],
        }),
      ),
    ).rejects.toThrow(/web_fetch refused/);
    expect(fetches).toBe(0);
  });

  it('uses the configured model for both analysts when PHASE_MODEL_ANALYSIS is on', async () => {
    const dir = root();
    const calls: string[] = [];
    const axes = Object.fromEntries(
      ['market_size', 'competition', 'differentiation', 'feasibility', 'complexity', 'dev_cost',
        'infra', 'monetization', 'cac_difficulty', 'retention', 'ops_risk', 'legal', 'scalability']
        .map((name) => [name, 0.7]),
    );
    const model = {
      complete: (request: { prompt: string }) => {
        calls.push(request.prompt);
        return Promise.resolve({
          text: request.prompt.includes('market analyst')
            ? JSON.stringify({
                demand: 0.8,
                trendVelocity: 0.7,
                willingnessToPay: 0.6,
                incumbencyWeakness: 0.5,
              })
            : JSON.stringify(axes),
        });
      },
    };
    const handlers = createPhasePathHandlers(
      { artifactRoot: dir, actor: 'system:pipeline', modelAnalysis: true, modelPhaseAnalysts: false },
      { pool: {} as never, policy: allow, fetcher, model },
    );
    const detail = await handlers.phases.run(
      context({
        goal: 'Find B2B finance pain',
        market: 'b2b-finance',
        sources: [
          'market',
          'industry',
          'competitor',
          'regulation',
          'community',
          'review',
          'trend',
          'job',
        ].map((category) => ({ url: `https://example.com/${category}`, category })),
      }),
    );
    expect(detail.detail).toContain('phases 1-8 generated');
    expect(calls.some((prompt) => prompt.includes('market analyst'))).toBe(true);
    expect(calls.some((prompt) => prompt.includes('product analyst'))).toBe(true);
  }, 30_000);

  it('generates and freezes the phases artifact', async () => {
    const dir = root();
    const handlers = createPhasePathHandlers(
      { artifactRoot: dir, actor: 'system:pipeline', modelAnalysis: false, modelPhaseAnalysts: false },
      { pool: {} as never, policy: allow, fetcher },
    );
    const detail = await handlers.phases.run(
      context({
        goal: 'Find B2B finance pain',
        market: 'b2b-finance',
        sources: [
          'market',
          'industry',
          'competitor',
          'regulation',
          'community',
          'review',
          'trend',
          'job',
        ].map((category) => ({ url: `https://example.com/${category}`, category })),
      }),
    );
    expect(detail.detail).toContain('phases 1-8 generated');
    expect(detail.detail).toContain('verified=false');
    expect(new PhaseArtifactStore(dir).read('run-phase-1')).toBeDefined();
  }, 30_000);
});

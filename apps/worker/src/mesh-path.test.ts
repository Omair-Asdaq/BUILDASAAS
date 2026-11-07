import type { ModelGateway } from '@buildasaas/model-gateway';
import { describe, expect, it } from 'vitest';

import type { WorkerModelGateways } from './agent-path.js';
import {
  buildMeshOrchestrator,
  loadMeshConfigIfConfigured,
  parseReviewScore,
} from './mesh-path.js';

const MODEL_ENV: NodeJS.ProcessEnv = {
  MODEL_API_KEY: 'not-a-real-key',
  MODEL_BASE_URL: 'https://example.invalid',
  MODEL_NAME: 'test-model',
  MODEL_PROVIDER: 'openai',
  AGENT_MESH: '1',
  AGENT_MESH_CODER_FAMILY: 'family-a',
  AGENT_MESH_REVIEWER_FAMILY: 'family-b',
};

const REVIEW_ENV: NodeJS.ProcessEnv = {
  ...MODEL_ENV,
  REVIEW_MODEL_API_KEY: 'not-a-real-key',
  REVIEW_MODEL_BASE_URL: 'https://example.invalid',
  REVIEW_MODEL_NAME: 'review-model',
  REVIEW_MODEL_PROVIDER: 'openai',
};

function fakeGateway(text: string): ModelGateway {
  return {
    complete: () =>
      Promise.resolve({
        text,
        provider: 'openai',
        model: 'fake',
        tokensIn: 1,
        tokensOut: 1,
        reasoningTokens: null,
        cached: false,
        cacheKind: 'none',
        similarity: null,
        costUsd: 0,
        latencyMs: 1,
      }),
    embed: () => Promise.resolve(new Array<number>(1536).fill(0)),
    stream: async function* () {
      await Promise.resolve();
      yield text;
    },
    cacheStats: () => ({ hits: 0, misses: 0, rate: 0, savedTokens: 0 }),
    embeddingCacheStats: () => ({ hits: 0, misses: 0, rate: 0, savedTokens: 0 }),
  } as unknown as ModelGateway;
}

function gateways(reviewerText: string, reviewerConfigured = true): WorkerModelGateways {
  return {
    coder: fakeGateway('export const answer = 42;'),
    reviewer: fakeGateway(reviewerText),
    reviewerConfigured,
    tier: 'L',
  };
}

describe('the mesh worker configuration', () => {
  it('is off unless AGENT_MESH=1, and refuses an unknown gate value', () => {
    expect(loadMeshConfigIfConfigured({})).toBeUndefined();
    expect(() => loadMeshConfigIfConfigured({ AGENT_MESH: 'yes' })).toThrow(/AGENT_MESH must be '1'/);
  });

  it('validates the model group and both declared families before boot', () => {
    expect(() => loadMeshConfigIfConfigured({ ...MODEL_ENV, MODEL_API_KEY: '' })).toThrow(
      /MODEL_API_KEY/,
    );
    expect(() => loadMeshConfigIfConfigured({ ...MODEL_ENV, AGENT_MESH_CODER_FAMILY: '' })).toThrow(
      /AGENT_MESH_CODER_FAMILY is required/,
    );
    expect(() =>
      loadMeshConfigIfConfigured({ ...MODEL_ENV, AGENT_MESH_ACCEPT_THRESHOLD: '1.5' }),
    ).toThrow(/between 0 and 1/);
    expect(loadMeshConfigIfConfigured(MODEL_ENV)).toMatchObject({
      coderFamily: 'family-a',
      reviewerFamily: 'family-a',
      maxTokens: 8192,
      reviewerPolicy: { acceptThreshold: 0.6, repeats: 4, granularity: 10 },
    });
  });

  it('parses only a bounded, finite score', () => {
    expect(parseReviewScore('{"score":0.9,"accepted":true,"findings":[]}')).toBe(0.9);
    expect(parseReviewScore('score: 0.7')).toBe(0.7);
    expect(parseReviewScore('{"score":2}')).toBeUndefined();
    expect(parseReviewScore('{"score":"0.9"}')).toBeUndefined();
    expect(parseReviewScore('no verdict here')).toBeUndefined();
  });
});

describe('the production mesh wiring', () => {
  it('registers the whole roster and rewrites critic independence from the configured routes', () => {
    const config = loadMeshConfigIfConfigured(MODEL_ENV);
    expect(config).toBeDefined();
    const wired = buildMeshOrchestrator(config!, {
      gateways: gateways('{"score":0.9}', false),
      resolveProvenance: () => Promise.resolve(null),
    });
    expect(wired.mesh.cards()).toHaveLength(13);
    // No separate reviewer route: the critic's declared family is the coder's, so a review cannot
    // claim an independence the call does not follow.
    expect(wired.mesh.cards().find((card) => card.role === 'critic')?.modelFamily).toBe('family-a');
    expect(wired.mesh.cards().find((card) => card.role === 'backend')?.modelFamily).toBe('family-a');
  });

  it('runs a capability stage through a specialist and an independent critic', async () => {
    const config = loadMeshConfigIfConfigured(REVIEW_ENV);
    expect(config).toBeDefined();
    const wired = buildMeshOrchestrator(config!, {
      gateways: gateways('{"score":0.9,"accepted":true,"findings":[]}'),
      resolveProvenance: () => Promise.resolve(null),
    });

    const outcome = await wired.orchestrator.runStage({
      id: 'build-api',
      capability: 'implement-api',
      skillId: 'build-api',
      payload: { contract: 'GET /health' },
    });

    expect(outcome.producerId).toBe('agent:backend');
    expect(outcome.reviewerId).toBe('agent:critic');
    expect(outcome.independent).toBe(true);
    expect(outcome.accepted).toBe(true);
    expect(outcome.score).toBe(0.9);
  });

  it('refuses a review that returns no score instead of inventing an acceptance', async () => {
    const config = loadMeshConfigIfConfigured(REVIEW_ENV);
    const wired = buildMeshOrchestrator(config!, {
      gateways: gateways('It looks fine to me.'),
      resolveProvenance: () => Promise.resolve(null),
    });

    const outcome = await wired.orchestrator.runStage({
      id: 'build-api',
      capability: 'implement-api',
      skillId: 'build-api',
      payload: { contract: 'GET /health' },
    });

    expect(outcome.accepted).toBe(false);
    expect(outcome.independent).toBe(false);
    expect(outcome.reviewDetail).toMatch(/self-verifier fallback/);
  });
});

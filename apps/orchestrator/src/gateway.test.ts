import { describe, expect, it } from 'vitest';
import type { BudgetCheck, HttpResponse, Transport } from '@buildasaas/model-gateway';

import { buildGateway, loadModelConfig } from './index.js';
import type { ModelConfig } from './index.js';

function jsonResponse(body: unknown): HttpResponse {
  return {
    ok: true,
    status: 200,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  };
}

const config: ModelConfig = {
  provider: 'openai',
  apiKey: 'test-key',
  baseUrl: 'https://gateway.example.test/openai',
  model: 'test-model',
};

describe('loadModelConfig', () => {
  it('requires a key, a base url and a model', () => {
    expect(() => loadModelConfig({})).toThrow(/MODEL_API_KEY/);
    expect(() => loadModelConfig({ MODEL_API_KEY: 'k' })).toThrow(/MODEL_BASE_URL/);
    expect(() => loadModelConfig({ MODEL_API_KEY: 'k', MODEL_BASE_URL: 'https://x' })).toThrow(/MODEL_NAME/);
  });

  it('reads a complete configuration', () => {
    expect(
      loadModelConfig({ MODEL_API_KEY: 'k', MODEL_BASE_URL: 'https://x', MODEL_NAME: 'm' }),
    ).toEqual({ provider: 'openai', apiKey: 'k', baseUrl: 'https://x', model: 'm' });
  });

  it('refuses a provider it cannot speak to', () => {
    expect(() =>
      loadModelConfig({ MODEL_API_KEY: 'k', MODEL_BASE_URL: 'https://x', MODEL_NAME: 'm', MODEL_PROVIDER: 'azure' }),
    ).toThrow(/MODEL_PROVIDER/);
  });

  it('never includes the key in an error message', () => {
    try {
      loadModelConfig({ MODEL_API_KEY: 'super-secret', MODEL_BASE_URL: 'https://x' });
      throw new Error('expected loadModelConfig to throw');
    } catch (error) {
      expect(error instanceof Error ? error.message : '').not.toContain('super-secret');
    }
  });
});

describe('buildGateway', () => {
  it('serves a repeat prompt from the exact cache and counts the hit', async () => {
    let calls = 0;
    const transport: Transport = () => {
      calls += 1;
      return Promise.resolve(
        jsonResponse({ choices: [{ message: { content: 'hi' } }], usage: { prompt_tokens: 2, completion_tokens: 3 } }),
      );
    };
    const gateway = buildGateway(config, { transport });

    const request = { tier: 'M' as const, prompt: 'same prompt', maxTokens: 8, temperature: 0 };
    const first = await gateway.complete(request);
    const second = await gateway.complete(request);

    expect(first.cacheKind).toBe('none');
    expect(second.cacheKind).toBe('exact');
    expect(second.costUsd).toBe(0);
    expect(calls).toBe(1);
    expect(gateway.cacheStats()).toMatchObject({ hits: 1, misses: 1, rate: 0.5 });
  });

  it('refuses a budget with no prices, because pricing at zero would never trip it', () => {
    const budget: BudgetCheck = { reserve: () => {}, release: () => {}, reconcile: () => {} };
    expect(() => buildGateway(config, { budget })).toThrow(/pricePerMillion is required/);
    // With prices supplied, the same budget is accepted.
    expect(() =>
      buildGateway(config, { budget, pricePerMillion: { input: 1, output: 2 } }),
    ).not.toThrow();
  });

  it('leaves the semantic cache off unless enabled', async () => {
    const transport: Transport = () =>
      Promise.resolve(
        jsonResponse({ choices: [{ message: { content: 'hi' } }], usage: { prompt_tokens: 2, completion_tokens: 3 } }),
      );
    const gateway = buildGateway(config, { transport });

    const base = { tier: 'M' as const, maxTokens: 8, temperature: 0, semanticEligible: true };
    await gateway.complete({ ...base, prompt: 'a' });
    const near = await gateway.complete({ ...base, prompt: 'a slightly different prompt' });

    expect(near.cacheKind).toBe('none');
  });
});

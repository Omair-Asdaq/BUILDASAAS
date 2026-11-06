import { describe, expect, it } from 'vitest';
import type { BudgetCheck, HttpResponse, Transport, UnknownUsageRecord } from '@buildasaas/model-gateway';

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
    expect(first.costUsd).toBeNull();
    expect(second.cacheKind).toBe('exact');
    expect(second.costUsd).toBe(0);
    expect(calls).toBe(1);
    expect(gateway.cacheStats()).toMatchObject({ hits: 1, misses: 1, rate: 0.5 });
  });

  it('uses explicitly configured prices rather than treating every call as unpriced', async () => {
    const transport: Transport = () => Promise.resolve(
      jsonResponse({ choices: [{ message: { content: 'hi' } }], usage: { prompt_tokens: 2, completion_tokens: 3 } }),
    );
    const gateway = buildGateway(config, { transport, pricePerMillion: { input: 1, output: 2 } });
    expect((await gateway.complete({ tier: 'M', prompt: 'priced', maxTokens: 8 })).costUsd).toBeCloseTo(0.000008);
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

  it('forwards unknown usage to the sink when one is supplied, and to nothing when it is not', async () => {
    // A provider error with no reported usage: the attempt was invoked, so its cost is unknown rather
    // than zero. A 400 is not retried, so this is exactly one attempt.
    const transport: Transport = () =>
      Promise.resolve({
        ok: false,
        status: 400,
        json: () => Promise.resolve({}),
        text: () => Promise.resolve('{"error":"fixture refused"}'),
      });
    const records: UnknownUsageRecord[] = [];
    const gateway = buildGateway(config, {
      transport,
      unknownUsageSink: {
        record: (attempt) => {
          records.push(attempt);
        },
      },
    });

    await expect(gateway.complete({ tier: 'M', prompt: 'p1', maxTokens: 8 })).rejects.toThrow(
      /all providers failed/,
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      provider: 'openai',
      model: 'test-model',
      tier: 'M',
      reason: 'attempt-failed',
      // `buildGateway` configures no cost cap, so there is no cost reservation to report.
      estimatedUsd: null,
    });

    // The default — no sink — keeps the old behaviour: the call still fails, and nothing is asked of
    // a store that does not exist.
    const plain = buildGateway(config, { transport });
    await expect(plain.complete({ tier: 'M', prompt: 'p2', maxTokens: 8 })).rejects.toThrow(
      /all providers failed/,
    );
    expect(records).toHaveLength(1);
  });
});

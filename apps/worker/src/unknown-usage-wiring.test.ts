import type { HttpResponse, Transport, UnknownUsageRecord } from '@buildasaas/model-gateway';
import { describe, expect, it } from 'vitest';

import { createPathGateways } from './agent-path.js';
import type { ModelEnv } from './agent-path.js';

/**
 * The worker's gateways are the ones that run a product's model calls, so the option that makes an
 * unknown attempt durable has to reach *them*. This checks the construction the worker uses
 * (`createPathGateways`, one gateway per role) rather than a gateway built by the test:
 * an injected transport keeps it offline, and a 400 is not retried, so one call is one attempt.
 */
const refusing: Transport = () =>
  Promise.resolve({
    ok: false,
    status: 400,
    json: () => Promise.resolve({}),
    text: () => Promise.resolve('{"error":"fixture refused"}'),
  } as HttpResponse);

function modelEnv(model: string): ModelEnv {
  return { provider: 'openai', apiKey: 'fixture-key', baseUrl: 'https://model.example.test', model };
}

describe('worker path gateways forward unknown usage to the supplied sink', () => {
  it('records one attempt per role, each on its own route', async () => {
    const records: UnknownUsageRecord[] = [];
    const { coder, reviewer } = createPathGateways({
      coder: modelEnv('fixture/coder'),
      reviewer: modelEnv('fixture/reviewer'),
      tier: 'L',
      transport: refusing,
      unknownUsageSink: {
        record: (attempt) => {
          records.push(attempt);
        },
      },
    });

    await expect(
      coder.complete({ tier: 'L', prompt: 'plan', maxTokens: 16, runId: 'run-1', stage: 'plan' }),
    ).rejects.toThrow(/all providers failed/);
    await expect(
      reviewer.complete({ tier: 'L', prompt: 'review', maxTokens: 16, runId: 'run-1', stage: 'review' }),
    ).rejects.toThrow(/all providers failed/);

    expect(records.map((record) => [record.model, record.route, record.stage])).toEqual([
      ['fixture/coder', 'openai|fixture/coder', 'plan'],
      ['fixture/reviewer', 'openai|fixture/reviewer', 'review'],
    ]);
    expect(records.every((record) => record.reason === 'attempt-failed')).toBe(true);
    // No cost cap is configured here, so there is no cost reservation to report — and never a zero.
    expect(records.every((record) => record.estimatedUsd === null)).toBe(true);
  });

  it('keeps the previous behaviour when no sink is supplied', async () => {
    const { coder } = createPathGateways({
      coder: modelEnv('fixture/coder'),
      reviewer: modelEnv('fixture/coder'),
      tier: 'L',
      transport: refusing,
    });

    // The call fails exactly as before; there is nothing to write anywhere, so nothing throws.
    await expect(
      coder.complete({ tier: 'L', prompt: 'plan', maxTokens: 16 }),
    ).rejects.toThrow(/all providers failed/);
  });
});

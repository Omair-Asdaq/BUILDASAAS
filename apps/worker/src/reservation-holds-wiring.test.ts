import { routeKey } from '@buildasaas/model-gateway';
import type {
  HttpResponse,
  ReservationHold,
  ReservationHoldInput,
  ReservationSettlement,
  ReservationStore,
  Transport,
} from '@buildasaas/model-gateway';
import { describe, expect, it } from 'vitest';

import { createWorkerModelGateways } from './agent-path.js';

/**
 * A store that keeps what it is given, so the test can read the hold the *worker's* gateways wrote.
 */
function fakeStore(): {
  store: ReservationStore;
  opened: ReservationHoldInput[];
  settled: { id: string; actual: ReservationSettlement }[];
} {
  const opened: ReservationHoldInput[] = [];
  const settled: { id: string; actual: ReservationSettlement }[] = [];
  let next = 0;
  return {
    opened,
    settled,
    store: {
      open: (input) => {
        opened.push(input);
        next += 1;
        return Promise.resolve({ id: `hold-${next}` });
      },
      settle: (id, actual) => {
        settled.push({ id, actual });
        return Promise.resolve(true);
      },
      release: () => Promise.resolve(true),
      listOpen: () => Promise.resolve<ReservationHold[]>([]),
    },
  };
}

/** One OpenAI-compatible answer with usage, so no network is involved. */
const answering: Transport = () =>
  Promise.resolve({
    ok: true,
    status: 200,
    json: () =>
      Promise.resolve({
        choices: [{ message: { content: 'fixture answer' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 20 },
      }),
    text: () => Promise.resolve(''),
  } as HttpResponse);

const MODEL_ENV: NodeJS.ProcessEnv = {
  MODEL_PROVIDER: 'openai',
  MODEL_API_KEY: 'fixture-key',
  MODEL_BASE_URL: 'https://model.example.test',
  MODEL_NAME: 'fixture/coder',
  MODEL_PRICE_IN: '2',
  MODEL_PRICE_OUT: '8',
  MODEL_COST_CAP_USD: '1',
};

const ROUTE = routeKey('openai', 'fixture/coder');

/**
 * Readiness gap 7 is about the *worker's* gateways: the ones that run a product's model calls and
 * the ones that own a pool. This checks `createWorkerModelGateways` itself — the construction
 * `bootstrapWorker` uses — so a store that never reached the gateway, or a cap instance the boot
 * could not re-apply a hold to, fails here.
 */
describe('createWorkerModelGateways: the durable store and the cap instance reach the gateways', () => {
  it('does not invoke an unpriced custom model under the worker cost cap', async () => {
    const { store, opened } = fakeStore();
    const env = { ...MODEL_ENV };
    delete env.MODEL_PRICE_IN;
    delete env.MODEL_PRICE_OUT;
    let calls = 0;
    const gateways = createWorkerModelGateways(env, 64, {
      reservations: store,
      transport: (...args) => { calls++; return answering(...args); },
    });
    await expect(gateways.coder.complete({ tier: gateways.tier, prompt: 'plan', maxTokens: 16 }))
      .rejects.toThrow(/no pricing/);
    expect(calls).toBe(0);
    expect(opened).toHaveLength(0);
  });

  it('passes the store to both roles and exposes the shared cap instance', async () => {
    const { store, opened, settled } = fakeStore();
    const gateways = createWorkerModelGateways(MODEL_ENV, 64, {
      reservations: store,
      transport: answering,
    });

    // The reviewer is the coder's model here (no REVIEW_MODEL_*), and the caps instance is the one
    // boot recovery needs to re-apply a previous process's open holds to.
    expect(gateways.providerCaps).toBeDefined();
    expect(gateways.reviewerConfigured).toBe(false);
    expect(gateways.providerCaps?.remainingUsd(ROUTE)).toBe(1);

    const result = await gateways.coder.complete({
      tier: gateways.tier,
      prompt: 'plan',
      maxTokens: 32,
      runId: 'run-1',
      stage: 'plan',
    });
    expect(result.text).toBe('fixture answer');

    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      route: ROUTE,
      provider: 'openai',
      model: 'fixture/coder',
      runId: 'run-1',
      stage: 'plan',
    });
    expect(opened[0]?.estimatedUsd).toBeGreaterThan(0);
    // The settled cost is the priced usage, and it is what the shared cap now holds as spend.
    expect(settled).toHaveLength(1);
    expect(settled[0]?.actual.actualTokens).toBe(30);
    if (result.costUsd === null) throw new Error('configured price should produce an estimated cost');
    expect(settled[0]?.actual.actualUsd).toBeCloseTo(result.costUsd, 9);
    expect(gateways.providerCaps?.spentUsd(ROUTE)).toBeCloseTo(result.costUsd, 9);
    expect(gateways.providerCaps?.remainingUsd(ROUTE)).toBeLessThan(1);
  });

  it('holds a reservation with no USD amount when no cost cap is configured', async () => {
    const { store, opened } = fakeStore();
    const env = { ...MODEL_ENV };
    delete env.MODEL_COST_CAP_USD;
    const gateways = createWorkerModelGateways(env, 64, {
      reservations: store,
      transport: answering,
    });

    expect(gateways.providerCaps).toBeUndefined();
    await gateways.reviewer.complete({ tier: gateways.tier, prompt: 'review', maxTokens: 16 });

    expect(opened).toHaveLength(1);
    expect(opened[0]?.estimatedUsd).toBeNull();
    expect(opened[0]?.runId).toBeUndefined();
  });

  it('keeps the previous behaviour when no store is supplied', async () => {
    const gateways = createWorkerModelGateways(MODEL_ENV, 64, { transport: answering });

    const result = await gateways.coder.complete({
      tier: gateways.tier,
      prompt: 'plan',
      maxTokens: 16,
    });
    expect(result.text).toBe('fixture answer');
    // Nothing durable was written; the cap is still the process-local one it always was.
    expect(gateways.providerCaps?.spentUsd(ROUTE)).toBeGreaterThan(0);
  });
});

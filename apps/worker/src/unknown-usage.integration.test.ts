import { PostgresUnknownUsageStore, createPool, runMigrations } from '@buildasaas/memory';
import {
  DefaultModelGateway,
  InMemoryCostLedger,
  ProviderCostCaps,
  ProviderError,
} from '@buildasaas/model-gateway';
import type { ProviderAdapter } from '@buildasaas/model-gateway';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { integrationGate } from './integration.js';

type Pool = ReturnType<typeof createPool>;

const databaseUrl = process.env.DATABASE_URL ?? '';
/** Unique per run: the read is newest-first over a shared table, so the rows are namespaced. */
const RUN_ID = `durable-unknown-${Date.now()}`;
const ROUTE = 'openai|fixture/gpt-unknown';

const gate = integrationGate(['DATABASE_URL']);

function unknownProvider(error: Error): ProviderAdapter {
  return {
    id: 'openai',
    complete: () => Promise.reject(error),
    embed: () => Promise.resolve([]),
  };
}

/**
 * The production shape of a sink: a Postgres store handed to the gateway through
 * `unknownUsageSink`. Building it over an explicit pool is how the worker and the orchestrator do it.
 */
function gatewayOver(pool: Pool, options: { maxAttempts?: number } = {}): DefaultModelGateway {
  return new DefaultModelGateway({
    providers: { openai: unknownProvider(new TypeError('fetch failed')) },
    routes: { L: [{ provider: 'openai', model: 'fixture/gpt-unknown' }] },
    retry: { maxAttempts: options.maxAttempts ?? 1, baseDelayMs: 0 },
    // A price and a cap, so the record carries a real reservation estimate rather than `null`.
    pricing: [
      { provider: 'openai', model: 'fixture/gpt-unknown', inputPerMillion: 1, outputPerMillion: 4 },
    ],
    providerCaps: new ProviderCostCaps({ [ROUTE]: 1 }),
    unknownUsageSink: new PostgresUnknownUsageStore(pool),
  });
}

/**
 * The restart simulation the readiness gap is about: the gateway's reservations and its in-memory
 * unknown-attempt records die with the process, and the durable record must not.
 *
 * Everything here is a fake provider over a fake error — no network, no provider, no spend. The
 * Postgres work is real, and this suite is gated so a run that skipped it is reported as a skip.
 */
describe.skipIf(!gate.enabled)('durable unknown-usage record <-> postgres', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('records an attempt the provider never reported usage for, attributed to its run and stage', async () => {
    const gateway = gatewayOver(pool);
    await expect(
      gateway.complete({
        tier: 'L',
        prompt: 'fixture prompt',
        maxTokens: 16,
        promptVersion: 'agent-path/code@2',
        runId: RUN_ID,
        stage: 'code',
      }),
    ).rejects.toThrow(/all providers failed/);

    const [record] = await new PostgresUnknownUsageStore(pool).list({ runId: RUN_ID });
    expect(record).toMatchObject({
      provider: 'openai',
      model: 'fixture/gpt-unknown',
      route: ROUTE,
      tier: 'L',
      reason: 'attempt-failed',
      promptVersion: 'agent-path/code@2',
      stage: 'code',
    });
    // A reservation upper bound, and clearly labelled as one: an estimate is not an invoice.
    expect(record?.estimatedUsd).toBeGreaterThan(0);
    expect(record?.estimatedUsd).toBeLessThan(1);
    // The sink was reached with no failure, so nothing was reported as a bookkeeping problem.
    expect(gateway.unknownUsageSinkFailureCount()).toBe(0);
  });

  it('is visible to a fresh pool and store after the writing process is gone', async () => {
    // A second pool is a second process's connection: nothing in it remembers the first one.
    const restarted = createPool(databaseUrl);
    try {
      await runMigrations(restarted);
      const records = await new PostgresUnknownUsageStore(restarted).list({ runId: RUN_ID });
      expect(records).toHaveLength(1);
      expect(records[0]?.reason).toBe('attempt-failed');

      // ...while the reservation itself is still process-local: a new gateway over the same route has
      // its whole cap again. The durable row is a record, not a hold, and no code re-establishes one.
      const governance = await restarted.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM model_unknown_usage WHERE run_id = $1',
        [RUN_ID],
      );
      expect(governance.rows[0]?.count).toBe('1');

      const fresh = gatewayOver(restarted);
      const headroom = fresh.headroom({ tier: 'L', prompt: 'fixture prompt', maxTokens: 16 });
      expect(headroom).toBeDefined();
      expect(headroom?.remainingUsd).toBe(1);
      expect(headroom?.worstCaseUsd).toBeGreaterThan(0);
    } finally {
      await restarted.end();
    }
  });

  it('writes exactly one record per attempt, not one per call', async () => {
    const runId = `${RUN_ID}-retry`;
    // A 500 is retried once, so one logical call makes two attempts and must leave two records.
    const gateway = new DefaultModelGateway({
      providers: { openai: unknownProvider(new ProviderError('openai', 500, 'fixture 500', null)) },
      routes: { L: [{ provider: 'openai', model: 'fixture/gpt-unknown' }] },
      retry: { maxAttempts: 2, baseDelayMs: 0 },
      pricing: [
        { provider: 'openai', model: 'fixture/gpt-unknown', inputPerMillion: 1, outputPerMillion: 4 },
      ],
      unknownUsageSink: new PostgresUnknownUsageStore(pool),
    });

    await expect(
      gateway.complete({ tier: 'L', prompt: 'fixture prompt', maxTokens: 16, runId, stage: 'review' }),
    ).rejects.toThrow(/all providers failed/);

    const records = await new PostgresUnknownUsageStore(pool).list({ runId, limit: 10 });
    expect(records.map((record) => record.reason)).toEqual(['attempt-failed', 'attempt-failed']);
  });

  it('records nothing for a call whose usage was reported', async () => {
    const runId = `${RUN_ID}-known`;
    const answered: ProviderAdapter = {
      id: 'openai',
      complete: () =>
        Promise.resolve({
          text: 'answered',
          tokensIn: 5,
          tokensOut: 6,
          reasoningTokens: null,
          finishReason: null,
        }),
      embed: () => Promise.resolve([]),
    };
    const gateway = new DefaultModelGateway({
      providers: { openai: answered },
      routes: { L: [{ provider: 'openai', model: 'fixture/gpt-unknown' }] },
      pricing: [
        { provider: 'openai', model: 'fixture/gpt-unknown', inputPerMillion: 1, outputPerMillion: 4 },
      ],
      unknownUsageSink: new PostgresUnknownUsageStore(pool),
    });

    await expect(
      gateway.complete({ tier: 'L', prompt: 'fixture prompt', maxTokens: 16, runId, stage: 'code' }),
    ).resolves.toMatchObject({ text: 'answered' });
    expect(await new PostgresUnknownUsageStore(pool).list({ runId })).toEqual([]);
  });

  it('leaves the call unchanged and the in-memory record visible when the store refuses the write', async () => {
    // A store over a pool whose connection is already closed: a real write failure, not a fake one.
    const dead = createPool(databaseUrl);
    await dead.end();
    const ledger = new InMemoryCostLedger();
    const gateway = new DefaultModelGateway({
      providers: { openai: unknownProvider(new TypeError('fetch failed')) },
      routes: { L: [{ provider: 'openai', model: 'fixture/gpt-unknown' }] },
      retry: { maxAttempts: 1, baseDelayMs: 0 },
      pricing: [
        { provider: 'openai', model: 'fixture/gpt-unknown', inputPerMillion: 1, outputPerMillion: 4 },
      ],
      ledger,
      unknownUsageSink: new PostgresUnknownUsageStore(dead),
    });

    const warn = console.warn;
    const warnings: string[] = [];
    console.warn = (message?: unknown) => {
      warnings.push(String(message));
    };
    try {
      await expect(
        gateway.complete({
          tier: 'L',
          prompt: 'fixture prompt',
          maxTokens: 16,
          runId: `${RUN_ID}-dead-pool`,
          stage: 'code',
        }),
      ).rejects.toThrow(/all providers failed: openai \(fetch failed/);
    } finally {
      console.warn = warn;
    }

    expect(gateway.unknownUsageSinkFailureCount()).toBe(1);
    // The in-memory record is not hidden by the failed write, and no estimate became a known cost.
    expect(ledger.unknownUsage).toHaveLength(1);
    expect(ledger.entries).toEqual([]);
    expect(warnings.some((message) => message.includes('unknown-usage sink did not record'))).toBe(
      true,
    );
    // Nothing reached the table, which is the honest outcome of a store that could not write.
    expect(await new PostgresUnknownUsageStore(pool).list({ runId: `${RUN_ID}-dead-pool` })).toEqual(
      [],
    );
  });
});

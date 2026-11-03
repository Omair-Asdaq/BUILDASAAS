import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

import {
  MAX_UNKNOWN_USAGE_LIMIT,
  PostgresUnknownUsageStore,
  createPool,
  runMigrations,
} from './index.js';
import { databaseUrl, describeDb } from './test-gate.js';

/** Unique per run: the read is a global newest-first page, so the rows are namespaced for assertions. */
const RUN_ID = `unknown-usage-${Date.now()}`;

/**
 * The durable record of unknown provider usage (FA-024, migration `0024_model_unknown_usage`).
 *
 * These are the facts the readiness gap needs: the record is written, it can be read back paged, and it
 * says "estimate", not "charge". It is gated like every other Postgres suite here — a skip is not a
 * pass, and `pnpm verify:db` fails if this file does not run.
 */
describeDb('model_unknown_usage <-> postgres integration', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('preserves a sub-micro-dollar unknown-usage estimate', async () => {
    const store = new PostgresUnknownUsageStore(pool);
    const runId = `${RUN_ID}-precision`;
    const stored = await store.record({
      provider: 'openai', model: 'fixture/precision', route: 'openai|fixture/precision',
      tier: 'L', reason: 'attempt-failed', estimatedTokens: 1, estimatedUsd: 0.0000004,
      latencyMs: 1, promptVersion: null, runId,
    });
    expect(stored.estimatedUsd).toBe(0.0000004);
    expect((await store.list({ runId }))[0]?.estimatedUsd).toBe(0.0000004);
  });

  it('stores an unknown attempt and reads it back with every field intact', async () => {
    const store = new PostgresUnknownUsageStore(pool);
    const at = new Date().toISOString();
    const stored = await store.record({
      provider: 'openai',
      model: 'fixture/gpt-unknown',
      route: 'openai|fixture/gpt-unknown',
      tier: 'L',
      reason: 'attempt-failed',
      estimatedTokens: 1234,
      estimatedUsd: 0.5,
      latencyMs: 4321,
      promptVersion: 'agent-path/code@2',
      runId: RUN_ID,
      stage: 'code',
      at,
    });

    expect(stored).toMatchObject({
      provider: 'openai',
      model: 'fixture/gpt-unknown',
      route: 'openai|fixture/gpt-unknown',
      tier: 'L',
      reason: 'attempt-failed',
      estimatedTokens: 1234,
      estimatedUsd: 0.5,
      latencyMs: 4321,
      promptVersion: 'agent-path/code@2',
      runId: RUN_ID,
      stage: 'code',
    });
    expect(stored.id).not.toBe('');
    expect(Date.parse(stored.at)).toBe(Date.parse(at));

    // Read back through a *separate* store over the same pool: the row is the database's, not the
    // object's, so it survives whatever happens to this process.
    const read = await new PostgresUnknownUsageStore(pool).list({ runId: RUN_ID });
    expect(read).toHaveLength(1);
    expect(read[0]).toEqual(stored);
  });

  it('keeps the absence of a cost reservation distinguishable from a measured zero', async () => {
    const store = new PostgresUnknownUsageStore(pool);
    const stored = await store.record({
      provider: 'anthropic',
      model: 'fixture/claude-unknown',
      route: 'anthropic|fixture/claude-unknown',
      tier: 'M',
      reason: 'usage-not-reported',
      estimatedTokens: 10,
      estimatedUsd: null,
      latencyMs: 90,
      promptVersion: null,
      runId: RUN_ID,
    });

    expect(stored.estimatedUsd).toBeNull();
    expect(stored.runId).toBe(RUN_ID);
    // No clock was supplied, so the row carries the database's own time.
    expect(Number.isNaN(Date.parse(stored.at))).toBe(false);
  });

  it('pages newest-first and refuses a page size it cannot honour', async () => {
    const store = new PostgresUnknownUsageStore(pool);
    for (const reason of ['caller-aborted', 'stream-terminated'] as const) {
      await store.record({
        provider: 'openai',
        model: 'fixture/page',
        route: 'openai|fixture/page',
        tier: 'S',
        reason,
        estimatedTokens: 1,
        estimatedUsd: null,
        latencyMs: 1,
        promptVersion: null,
        runId: RUN_ID,
      });
    }

    const first = await store.list({ runId: RUN_ID, limit: 1 });
    expect(first).toHaveLength(1);
    // Newest first: the last row written is the first one read.
    expect(first[0]?.reason).toBe('stream-terminated');

    const both = await store.list({ runId: RUN_ID, limit: 2 });
    expect(both.map((entry) => entry.reason)).toEqual(['stream-terminated', 'caller-aborted']);

    await expect(store.list({ limit: 0 })).rejects.toThrow(/limit must be an integer/);
    await expect(store.list({ limit: MAX_UNKNOWN_USAGE_LIMIT + 1 })).rejects.toThrow(
      /limit must be an integer/,
    );
  });

  it('rejects a reason or tier the gateway cannot produce', async () => {
    const store = new PostgresUnknownUsageStore(pool);
    await expect(
      store.record({
        provider: 'openai',
        model: 'fixture/bad-reason',
        route: 'openai|fixture/bad-reason',
        tier: 'L',
        reason: 'looks-fine-honest',
        estimatedTokens: 1,
        estimatedUsd: null,
        latencyMs: 1,
        promptVersion: null,
        runId: RUN_ID,
      }),
    ).rejects.toThrow(/model_unknown_usage_reason_check/);
  });
});

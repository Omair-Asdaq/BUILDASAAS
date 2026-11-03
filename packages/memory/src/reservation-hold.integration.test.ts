import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { PostgresReservationStore, createPool, runMigrations } from './index.js';
import { databaseUrl, describeDb } from './test-gate.js';

/**
 * Unique per run: `listOpen` is a global read (it is what a restarting worker makes), so every
 * assertion below is scoped by this run's own routes and this run's attributed holds.
 */
const RUN_ID = `reservation-hold-${Date.now()}`;

/** The route this run writes: unique per run, so nothing else can appear among its rows. */
function routeFor(name: string): { route: `openai|${string}`; model: string } {
  const model = `fixture/hold-${RUN_ID}-${name}`;
  return { route: `openai|${model}`, model };
}

/**
 * The durable reservation hold (readiness gap 7 residual, FA-024, migration
 * `0025_model_reservation_hold`).
 *
 * What the readiness gap needs firmly established here: a hold is stored and readable, it leaves
 * `open` exactly once, and a settled row carries what the provider reported while a released row
 * carries nothing. Gated like every other Postgres suite here — a skip is not a pass, and
 * `pnpm verify:db` fails if this file does not run.
 */
describeDb('model_reservation_hold <-> postgres integration', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('stores an open hold and reads it back with every field intact', async () => {
    const store = new PostgresReservationStore(pool);
    const { route, model } = routeFor('open');

    const { id } = await store.open({
      route,
      provider: 'openai',
      model,
      estimatedTokens: 1234,
      estimatedUsd: 0.5,
      runId: RUN_ID,
      stage: 'code',
    });
    expect(id).not.toBe('');

    const stored = await store.get(id);
    expect(stored).toMatchObject({
      id,
      route,
      provider: 'openai',
      model,
      estimatedTokens: 1234,
      // numeric comes back as a string; the store hands it over as a number.
      estimatedUsd: 0.5,
      runId: RUN_ID,
      stage: 'code',
      status: 'open',
      actualTokens: null,
      actualUsd: null,
      settledAt: null,
    });
    expect(Number.isNaN(Date.parse(stored?.createdAt ?? ''))).toBe(false);

    // Read through a *separate* store over the same pool: the row is the database's, not the object's.
    const listed = (await new PostgresReservationStore(pool).listOpen()).filter(
      (hold) => hold.route === route,
    );
    expect(listed.map((hold) => hold.id)).toEqual([id]);
    expect(listed[0]).toEqual(stored);
  });

  it('keeps the absence of a USD reservation distinguishable from a zero', async () => {
    const store = new PostgresReservationStore(pool);
    const { route, model } = routeFor('no-cap');

    const { id } = await store.open({
      route,
      provider: 'openai',
      model,
      // No per-route cost cap was configured, so nothing was reserved in USD.
      estimatedUsd: null,
      estimatedTokens: 10,
      runId: RUN_ID,
    });
    expect((await store.get(id))?.estimatedUsd).toBeNull();
    expect((await store.get(id))?.runId).toBe(RUN_ID);
    expect((await store.get(id))?.stage).toBeNull();
  });

  it('lists open holds oldest first', async () => {
    const store = new PostgresReservationStore(pool);
    const first = routeFor('order-a');
    const second = routeFor('order-b');

    const a = await store.open({
      route: first.route,
      provider: 'openai',
      model: first.model,
      estimatedTokens: 1,
      estimatedUsd: 0.01,
      runId: RUN_ID,
    });
    const b = await store.open({
      route: second.route,
      provider: 'openai',
      model: second.model,
      estimatedTokens: 1,
      estimatedUsd: 0.02,
      runId: RUN_ID,
    });

    const open = await store.listOpen();
    const mine = open.filter((hold) => hold.route === first.route || hold.route === second.route);
    expect(mine.map((hold) => hold.id)).toEqual([a.id, b.id]);
    // And the order is the column's, not the insert's: the read is ordered by created_at.
    const times = mine.map((hold) => Date.parse(hold.createdAt));
    expect(times).toEqual([...times].sort((left, right) => left - right));
    // Rows for other routes (another suite's, or another run's) are not this run's concern, but every
    // row returned is open.
    expect(open.every((hold) => hold.status === 'open')).toBe(true);
  });

  it('settles once, records what the provider reported, and does not settle a second time', async () => {
    const store = new PostgresReservationStore(pool);
    const { route, model } = routeFor('settle');

    const { id } = await store.open({
      route,
      provider: 'openai',
      model,
      estimatedTokens: 500,
      estimatedUsd: 0.25,
      runId: RUN_ID,
    });

    expect(await store.settle(id, { actualTokens: 432, actualUsd: 0.1875 })).toBe(true);
    const settled = await store.get(id);
    expect(settled).toMatchObject({
      status: 'settled',
      actualTokens: 432,
      actualUsd: 0.1875,
    });
    expect(settled?.settledAt).not.toBeNull();
    expect((await store.listOpen()).map((hold) => hold.id)).not.toContain(id);

    // Idempotent: the second settle changes nothing and reports that the row was not open any more.
    expect(await store.settle(id, { actualTokens: 1, actualUsd: 1 })).toBe(false);
    expect(await store.get(id)).toMatchObject({ actualTokens: 432, actualUsd: 0.1875 });
  });

  it('releases a hold that never reached the provider, exactly once', async () => {
    const store = new PostgresReservationStore(pool);
    const { route, model } = routeFor('release');

    const { id } = await store.open({
      route,
      provider: 'openai',
      model,
      estimatedTokens: 100,
      estimatedUsd: 0.1,
      runId: RUN_ID,
    });

    expect(await store.release(id)).toBe(true);
    expect(await store.get(id)).toMatchObject({
      status: 'released',
      // A release states nothing about usage, so it records nothing.
      actualTokens: null,
      actualUsd: null,
    });
    expect((await store.listOpen()).map((hold) => hold.id)).not.toContain(id);
    // Idempotent, and a released hold cannot be settled afterwards.
    expect(await store.release(id)).toBe(false);
    expect(await store.settle(id, { actualTokens: 5, actualUsd: 0.5 })).toBe(false);
    expect(await store.get(id)).toMatchObject({ status: 'released', actualTokens: null });
  });

  it('treats settle and release of an unknown id as a no-op, never an error', async () => {
    const store = new PostgresReservationStore(pool);
    // A duplicate write after a crash is expected; it must not fail the caller of a settled call.
    expect(await store.settle('no-such-hold', { actualTokens: 1, actualUsd: 0.1 })).toBe(false);
    expect(await store.release('no-such-hold')).toBe(false);
    expect(await store.get('no-such-hold')).toBeNull();
  });

  it('refuses values the table cannot hold, before it writes them', async () => {
    const store = new PostgresReservationStore(pool);
    const { route, model } = routeFor('invalid');

    await expect(
      store.open({
        route,
        provider: 'openai',
        model,
        estimatedTokens: -1,
        estimatedUsd: null,
      }),
    ).rejects.toThrow(/estimatedTokens must be a non-negative integer/);

    await expect(
      store.open({
        route,
        provider: 'openai',
        model,
        estimatedTokens: 1,
        estimatedUsd: Number.NaN,
      }),
    ).rejects.toThrow(/estimatedUsd must be a finite, non-negative number/);

    // A route that disagrees with its provider and model would make the row claim a spend the cap
    // does not account for.
    await expect(
      store.open({
        route: 'anthropic|other-model',
        provider: 'openai',
        model,
        estimatedTokens: 1,
        estimatedUsd: null,
      }),
    ).rejects.toThrow(/does not agree with provider\/model/);

    await expect(store.settle('anything', { actualTokens: -5, actualUsd: 0 })).rejects.toThrow(
      /actualTokens must be a non-negative integer/,
    );
    await expect(store.settle('anything', { actualTokens: 1, actualUsd: -1 })).rejects.toThrow(
      /actualUsd must be a finite, non-negative number/,
    );
  });

  it('has the schema refuse a status or a settled row without actuals', async () => {
    // Written directly, bypassing the store: this is the constraint doing the work, not the class.
    await expect(
      pool.query(
        `INSERT INTO model_reservation_hold (id, route, provider, model, estimated_tokens, status)
         VALUES ('bad-status-fixture', 'openai|fixture/bad-status', 'openai', 'fixture/bad-status', 1, 'forgotten')`,
      ),
    ).rejects.toThrow(/model_reservation_hold_status_check/);

    await expect(
      pool.query(
        `INSERT INTO model_reservation_hold (id, route, provider, model, estimated_tokens, status)
         VALUES ('settled-without-actuals', 'openai|fixture/bare-settled', 'openai', 'fixture/bare-settled', 1, 'settled')`,
      ),
    ).rejects.toThrow(/model_reservation_hold_settled_actuals/);
  });
});

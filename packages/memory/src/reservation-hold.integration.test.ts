import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { PostgresEventLog, PostgresReservationStore, createPool, runMigrations } from './index.js';
import type { ReservationStatus } from './index.js';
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

  it('preserves sub-micro-dollar reservations and settlements across database reads', async () => {
    const store = new PostgresReservationStore(pool);
    const { route, model } = routeFor('fractional-cent');
    const { id } = await store.open({
      route, provider: 'openai', model, estimatedTokens: 1, estimatedUsd: 0.0000004,
    });
    expect((await store.get(id))?.estimatedUsd).toBe(0.0000004);
    expect((await store.listOpen()).find((hold) => hold.id === id)?.estimatedUsd).toBe(0.0000004);
    await store.settle(id, { actualTokens: 1, actualUsd: 0.0000003 });
    expect((await store.get(id))?.actualUsd).toBe(0.0000003);
  });

  it('rolls back an operator settlement or release if its audit cannot be built', async () => {
    const store = new PostgresReservationStore(pool);
    for (const action of ['settle', 'release'] as const) {
      const { route, model } = routeFor(`audit-failure-${action}`);
      const { id } = await store.open({ route, provider: 'openai', model, estimatedTokens: 1, estimatedUsd: 0.01 });
      const fail = (): never => { throw new Error('audit unavailable'); };
      const attempt = action === 'settle'
        ? store.settleWithAudit(id, { actualTokens: 1, actualUsd: 0.01 }, fail)
        : store.releaseWithAudit(id, fail);
      await expect(attempt).rejects.toThrow('audit unavailable');
      expect((await store.get(id))?.status).toBe('open');
    }
  });

  it('commits one transition and its event together, and rolls back an invalid event', async () => {
    const store = new PostgresReservationStore(pool);
    const { route, model } = routeFor('audit-commit');
    const { id } = await store.open({ route, provider: 'openai', model, estimatedTokens: 1, estimatedUsd: null });
    await expect(store.releaseWithAudit(id, () => ({ actor: 'operator', type: 'fixture', payload: { id }, at: 'invalid' }))).rejects.toThrow();
    expect((await store.get(id))?.status).toBe('open');
    const hold = await store.releaseWithAudit(id, () => ({ actor: 'operator', type: 'fixture.reservation_released', payload: { id } }));
    expect(hold?.status).toBe('released');
    expect(await store.releaseWithAudit(id, () => { throw new Error('must not audit twice'); })).toBeNull();
    const log = new PostgresEventLog(pool);
    expect((await log.read()).filter((event) => event.type === 'fixture.reservation_released' && (event.payload as { id?: string }).id === id)).toHaveLength(1);
    expect((await log.verify()).valid).toBe(true);
  });

  it('allows only one concurrent operator transition and one event', async () => {
    const store = new PostgresReservationStore(pool);
    const { route, model } = routeFor('audit-race');
    const { id } = await store.open({ route, provider: 'openai', model, estimatedTokens: 1, estimatedUsd: null });
    const audit = () => ({ actor: 'operator', type: 'fixture.reservation_race', payload: { id } });
    const results = await Promise.all([
      store.settleWithAudit(id, { actualTokens: 3, actualUsd: 0.01 }, audit),
      store.releaseWithAudit(id, audit),
    ]);
    expect(results.filter((result) => result !== null)).toHaveLength(1);
    const log = new PostgresEventLog(pool);
    expect((await log.read()).filter((event) => event.type === 'fixture.reservation_race' && (event.payload as { id?: string }).id === id)).toHaveLength(1);
    expect((await log.verify()).valid).toBe(true);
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

  it('lists every status, paged oldest first, with a bounded default', async () => {
    const store = new PostgresReservationStore(pool);
    // Four holds this test owns, written oldest first: two stay open, one is settled, one released.
    const ids = new Map<string, string>();
    for (const name of ['page-a', 'page-b', 'page-c', 'page-d']) {
      const { route, model } = routeFor(name);
      const { id } = await store.open({
        route,
        provider: 'openai',
        model,
        estimatedTokens: 10,
        estimatedUsd: null,
        runId: RUN_ID,
      });
      ids.set(name, id);
    }
    const openFirst = ids.get('page-a');
    const settledOne = ids.get('page-b');
    const releasedOne = ids.get('page-c');
    const openLast = ids.get('page-d');
    if (
      openFirst === undefined ||
      settledOne === undefined ||
      releasedOne === undefined ||
      openLast === undefined
    ) {
      throw new Error('the four holds this test opened must have ids');
    }
    expect(await store.settle(settledOne, { actualTokens: 7, actualUsd: 0.07 })).toBe(true);
    expect(await store.release(releasedOne)).toBe(true);

    const open = await store.list({ status: 'open', limit: 1000 });
    expect(open.every((hold) => hold.status === 'open')).toBe(true);
    expect(open.map((hold) => hold.id)).toEqual(expect.arrayContaining([openFirst, openLast]));
    expect(open.map((hold) => hold.id)).not.toContain(settledOne);

    const settled = await store.list({ status: 'settled' });
    expect(settled.every((hold) => hold.status === 'settled')).toBe(true);
    expect(settled.map((hold) => hold.id)).toContain(settledOne);
    expect(settled.map((hold) => hold.id)).not.toContain(openFirst);

    const released = await store.list({ status: 'released' });
    expect(released.every((hold) => hold.status === 'released')).toBe(true);
    expect(released.map((hold) => hold.id)).toContain(releasedOne);
    expect(released.map((hold) => hold.id)).not.toContain(openLast);

    // Paging composes: two pages of two are the first four rows of the same order, row for row.
    const four = await store.list({ limit: 4 });
    expect(four).toHaveLength(4);
    const firstTwo = await store.list({ limit: 2 });
    const nextTwo = await store.list({ limit: 2, offset: 2 });
    expect([...firstTwo, ...nextTwo]).toEqual(four);

    // A page taken from the *end* of the table is this test's four rows, in the order they were
    // written — the `(created_at, id)` order, read with an offset rather than by guessing.
    const counted = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM model_reservation_hold',
    );
    const total = Number(counted.rows[0]?.count ?? '0');
    expect(total).toBeGreaterThanOrEqual(4);
    const tail = await store.list({ limit: 4, offset: total - 4 });
    expect(tail.map((hold) => hold.id)).toEqual([openFirst, settledOne, releasedOne, openLast]);

    // No bounds at all is the documented page of 200, not the whole table.
    expect((await store.list()).map((hold) => hold.id)).toEqual(
      (await store.list({ limit: 200 })).map((hold) => hold.id),
    );
  });

  it('refuses an unknown status or a bad bound before it reaches SQL', async () => {
    // A pool that fails the test if it is asked anything: these refusals live in front of the query.
    const untouched = {
      query: () => Promise.reject(new Error('the store must not reach SQL here')),
    } as unknown as Pool;
    const store = new PostgresReservationStore(untouched);

    await expect(store.list({ status: 'forgotten' as ReservationStatus })).rejects.toThrow(
      /status is not a known reservation status/,
    );
    await expect(store.list({ limit: 0 })).rejects.toThrow(/limit must be an integer between 1 and 1000/);
    await expect(store.list({ limit: 1001 })).rejects.toThrow(
      /limit must be an integer between 1 and 1000/,
    );
    await expect(store.list({ limit: 2.5 })).rejects.toThrow(
      /limit must be an integer between 1 and 1000/,
    );
    await expect(store.list({ offset: -1 })).rejects.toThrow(/offset must be a non-negative integer/);
    await expect(store.list({ offset: 1.5 })).rejects.toThrow(
      /offset must be a non-negative integer/,
    );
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
